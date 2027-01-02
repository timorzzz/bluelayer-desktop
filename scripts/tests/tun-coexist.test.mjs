import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../../src/hooks/use-tun-mode.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
	compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});

function fixture({ proxy, tun, platform = "windows", ignore = false, reject = false }) {
	const writes = [];
	const reads = [];
	const verge = { enable_system_proxy: proxy, enable_tun_mode: tun };
	const runtime = { tun: { enable: tun } };
	const modules = {
		"@/hooks/use-verge": {
			useVerge: () => ({
				verge,
				async patchVerge(patch) {
					writes.push({ ...patch });
					if (reject) throw new Error("service refused");
					Object.assign(verge, patch);
					if (!ignore) runtime.tun.enable = patch.enable_tun_mode;
				},
			}),
		},
		"@/providers/app-data-context": {
			useAppData: () => ({
				clashConfig: runtime,
				refreshClashConfig: async () => ({ data: runtime }),
			}),
		},
		"@/services/query-client": {
			queryClient: { invalidateQueries: async ({ queryKey }) => { reads.push(queryKey[0]); } },
		},
		"@/utils/get-system": { __esModule: true, default: () => platform },
	};
	const exports = {};
	runInNewContext(outputText, { require: (key) => modules[key], exports });
	return { hook: exports.useTunMode, writes, reads, verge, runtime };
}

const stateReads = ["getSystemProxy", "getAutotemProxy", "getSystemState", "serviceRegistered"];

for (const proxy of [true, false]) {
	test(`Windows TUN on and off preserve system proxy ${proxy}`, async () => {
		const f = fixture({ proxy, tun: false });
		for (const target of [true, false]) {
			await f.hook().setTunMode(target);
			assert.deepEqual(f.writes.at(-1), { enable_tun_mode: target });
			assert.equal(f.verge.enable_system_proxy, proxy);
			assert.equal(f.hook().enabled, target);
		}
		assert.deepEqual(f.reads, [...stateReads, ...stateReads]);
	});
}

test("Windows ignored TUN write leaves indicator on the observed core state", async () => {
	const f = fixture({ proxy: true, tun: false, ignore: true });
	await assert.rejects(f.hook().setTunMode(true), /内核未确认/);
	assert.equal(f.hook().enabled, false);
	assert.equal(f.verge.enable_system_proxy, true);
});

test("service refusal retains the original error and refreshes Windows proxy and service state", async () => {
	const f = fixture({ proxy: true, tun: false, reject: true });
	await assert.rejects(f.hook().setTunMode(true), /service refused/);
	assert.deepEqual(f.reads, stateReads);
	assert.equal(f.hook().enabled, false);
	assert.equal(f.verge.enable_system_proxy, true);
});

for (const platform of ["linux", "macos"]) {
	test(platform + " keeps its switch policy and refreshes proxy and service state", async () => {
		const f = fixture({ proxy: true, tun: false, platform });
		await f.hook().setTunMode(true);
		assert.deepEqual(f.writes, [{ enable_tun_mode: true, enable_system_proxy: false }]);
		assert.deepEqual(f.reads, stateReads);
	});
}
