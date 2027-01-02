// Exercise each packaged core over its real IPC transport. No subscription,
// system proxy, public test site or system trust-store change is involved.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));
const windows = process.platform === "win32";
const target = process.argv[2];
assert.match(target ?? "", /^(?:x86_64-(?:pc-windows-msvc|unknown-linux-gnu|apple-darwin)|aarch64-apple-darwin)$/);
const binaries = ["bluelayer-mihomo", "bluelayer-mihomo-alpha"].map((name) =>
	join(root, "src-tauri", "sidecar", name + "-" + target + (windows ? ".exe" : "")),
);
await Promise.all(binaries.map((binary) => access(binary)));

async function certificate(cwd) {
	// A config file also works with LibreSSL, which lacks req -addext.
	await writeFile(join(cwd, "localhost.cnf"), [
		"[req]", "prompt=no", "distinguished_name=dn", "x509_extensions=ext",
		"[dn]", "CN=localhost", "[ext]", "subjectAltName=IP:127.0.0.1,DNS:localhost",
		"basicConstraints=critical,CA:TRUE", "extendedKeyUsage=serverAuth", "",
	].join("\n"));
	// Git for Windows ships OpenSSL, but PowerShell may not include it in PATH.
	const gitOpenSSL = join(process.env.ProgramFiles || "C:/Program Files", "Git", "usr", "bin", "openssl.exe");
	const openssl = windows && existsSync(gitOpenSSL) ? gitOpenSSL : "openssl";
	const { stdout: cert } = await run(openssl, [
		"req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-sha256",
		"-keyout", "localhost.key", "-config", "localhost.cnf",
	], { cwd, windowsHide: true, timeout: 15000 });
	return { cert, key: await readFile(join(cwd, "localhost.key")) };
}

function ipc(socketPath, path) {
	return new Promise((resolve, reject) => {
		const req = request({ socketPath, path, agent: false, signal: AbortSignal.timeout(5000) }, (res) => {
			let body = "";
			res.setEncoding("utf8");
			res.on("data", (chunk) => { body += chunk; });
			res.on("error", reject);
			res.on("end", () => resolve({ status: res.statusCode, body }));
		});
		req.on("error", reject);
		req.end();
	});
}

const hits = [];
function respond(req, res) {
	hits.push(req.method + " " + req.url);
	const path = req.url.split("?")[0];
	const slow = path === "/slow";
	const status = { "/204": 204, "/200": 200, "/302": 302, "/500": 500, "/slow": 204 }[path] ?? 404;
	setTimeout(() => {
		if (res.destroyed) return;
		if (status === 302) res.setHeader("Location", "/204");
		res.writeHead(status);
		res.end();
	}, slow ? 1500 : 20).unref();
}

async function verifyController(socket, base) {
	await verifyDelay(socket, base, "/proxies/fixture", "delay");
	// This route belongs only to its provider, not to the global proxy map.
	const providers = await ipc(socket, "/providers/proxies");
	assert.equal(providers.status, 200);
	const provider = JSON.parse(providers.body).providers["test provider"];
	assert.equal(provider.vehicleType, "Inline");
	assert.equal(provider.proxies[0].name, "direct fixture");
	assert.equal(provider.proxies[0]["provider-name"], "test provider");
	assert.equal((await ipc(socket, "/proxies/direct%20fixture")).status, 404);
	await verifyDelay(socket, base, "/providers/proxies/test%20provider/direct%20fixture", "healthcheck");
}

async function verifyDelay(socket, base, proxy, operation) {
	const last = new Map();
	for (const path of ["/204", "/200", "/302", "/500", "/slow", "/204"]) {
		hits.length = 0;
		const url = base + path + "#bluelayer-smoke";
		const slow = path === "/slow";
		const query = new URLSearchParams({ url, expected: "204", timeout: slow ? "250" : "3000" });
		const reply = await ipc(socket, proxy + "/" + operation + "?" + query);
		assert.equal(reply.status, slow ? 504 : 200, path + " " + reply.body);
		assert.deepEqual(hits, Array(slow ? 1 : 2).fill("HEAD " + path));
		const { delay } = JSON.parse(reply.body);
		// Even a non-204 can return a positive delay. The URL-specific
		// history is where these versions of Mihomo record a status mismatch.
		if (slow) assert.equal(delay, undefined);
		else assert.ok(Number.isInteger(delay) && delay > 0);
		const snapshot = await ipc(socket, proxy);
		assert.equal(snapshot.status, 200);
		const state = JSON.parse(snapshot.body).extra[url];
		const record = state.history.at(-1);
		assert.ok(record.time && record.time !== last.get(url), "stale history " + path);
		last.set(url, record.time);
		assert.equal(state.alive, path === "/204", path);
		assert.equal(record.delay, state.alive ? delay : 0, path);
	}
}

async function verifyRust(socket, base) {
	const { stdout } = await run("cargo", [
		"test", "--locked", "-p", "bluelayer-core-snapshot", "--lib", "strict_delay_loopback",
		"--", "--ignored", "--nocapture",
	], {
		cwd: root, windowsHide: true, timeout: 180000,
		env: { ...process.env, BLUELAYER_DELAY_SOCKET: socket, BLUELAYER_DELAY_URL: base },
	});
	process.stdout.write(stdout);
	assert.match(stdout, /test result: ok\. [1-9]\d* passed;/, "Rust loopback test did not run");
}

async function check(binary, directory, cert, base) {
	const cwd = await mkdtemp(join(directory, "core-"));
	const socket = windows ? "\\\\.\\pipe\\bl-delay-" + process.pid + "-" + Date.now() : join(cwd, "d.sock");
	const core = spawn(binary, ["-d", cwd, "-f", "-", windows ? "-ext-ctl-pipe" : "-ext-ctl-unix", socket], {
		cwd, windowsHide: true, stdio: ["pipe", "inherit", "inherit"],
		env: { ...process.env, DISABLE_SYSTEM_CA: "true", DISABLE_EMBED_CA: "true" },
	});
	let failure;
	const closed = once(core, "close").catch((error) => { failure = error; });
	try {
		core.stdin.on("error", (error) => { failure = error; });
		core.stdin.end(JSON.stringify({
			"unified-delay": true, "allow-lan": false, "log-level": "warning",
			dns: { enable: false }, profile: { "store-selected": false },
			// This spelling is the actual config key in both bundled cores.
			tls: { "custom-certifactes": [cert] },
			"proxy-providers": {
				"test provider": { type: "inline", payload: [{ name: "direct fixture", type: "direct" }] },
			},
			"proxy-groups": [{ name: "fixture", type: "select", proxies: ["DIRECT"] }],
			rules: ["MATCH,DIRECT"],
		}));
		const deadline = Date.now() + 15000;
		let version;
		do {
			await sleep(75);
			if (failure) throw failure;
			assert.equal(core.exitCode, null, binary + " stopped during startup");
			assert.ok(Date.now() < deadline, "Controller unavailable");
			version = await ipc(socket, "/version").catch(() => null);
		} while (version?.status !== 200);
		console.log("Strict HTTPS 204 smoke", binary, JSON.parse(version.body).version);
		await verifyController(socket, base);
		await verifyRust(socket, base);
	} finally {
		if (core.exitCode === null && core.signalCode === null) core.kill();
		await closed;
	}
}

// Keep Unix socket paths within macOS's sockaddr_un limit, even on CI.
const directory = await mkdtemp(join(windows ? tmpdir() : "/tmp", "bl-delay-"));
try {
	const tls = await certificate(directory);
	const server = createServer(tls, respond);
	try {
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		const base = "https://127.0.0.1:" + server.address().port;
		for (const binary of binaries) await check(binary, directory, tls.cert, base);
	} finally {
		server.closeAllConnections();
		server.close();
	}
} finally {
	await rm(directory, { recursive: true, force: true, maxRetries: 3 });
}
