"""Check one flavor's assembled APKs and prepare its GitHub Actions artifacts."""
import argparse
import hashlib
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
ABIS = {"armeabi-v7a", "arm64-v8a", "x86", "x86_64"}
DEVICES = {
    "phone": ("Mobile", "com.bluelayer.accounttest.portaltest", 29,
              "0527e4954ab45dca1c85fbd3355cb3c06456b2d4ce8a97529b1df3233e19b90b"),
    "tv": ("TV", "com.bluelayer.tv", 24,
           "8e3358aa530e13332dc1cc5b80ece5099233843ef29a6f870d05b766e99c8354"),
}


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def check_payload(apk, flavor):
    expected = {}
    for source_set in ("main", flavor):
        for directory, prefix in (("assets", "assets"), ("jniLibs", "lib")):
            base = ROOT / "src" / source_set / directory
            for path in base.rglob("*"):
                if path.is_file():
                    expected[prefix + "/" + path.relative_to(base).as_posix()] = path
    with ZipFile(apk) as archive:
        actual = [n for n in archive.namelist() if n.startswith(("assets/", "lib/")) and not n.endswith("/")]
        if len(actual) != len(set(actual)) or set(actual) != expected.keys():
            raise ValueError(f"{apk.name}: asset/native file list differs from the flavor source")
        required = {f"lib/{abi}/{name}.so" for abi in ABIS for name in ("libmihomo", "liblaunch")}
        if {n for n in actual if n.startswith("lib/")} != required:
            raise ValueError(f"{apk.name}: incomplete native libraries for the four ABIs")
        for name, path in expected.items():
            with archive.open(name) as entry:
                if hashlib.file_digest(entry, "sha256").hexdigest() != sha256(path):
                    raise ValueError(f"{apk.name}: payload hash differs for {name}")


def metadata(flavor, build_type):
    directory = ROOT / "build/outputs/apk" / flavor / build_type
    info = json.loads((directory / "output-metadata.json").read_text())
    element, = info["elements"]
    if element.get("filters"):
        raise ValueError(f"{flavor} {build_type}: expected one universal APK")
    return directory / element["outputFile"], element


def check_manifest(apk, tools, app_id, version, min_sdk):
    badging = subprocess.check_output([tools / "aapt", "dump", "badging", apk], text=True)
    package = re.search(r"^package: (.*)$", badging, re.MULTILINE)
    fields = dict(re.findall(r"(\w+)='([^']*)'", package.group(1))) if package else {}
    expected = {"name": app_id, "versionCode": str(version["versionCode"]), "versionName": version["versionName"]}
    if any(fields.get(key) != value for key, value in expected.items()):
        raise ValueError(f"{apk.name}: packaged application ID or version differs")
    if f"sdkVersion:'{min_sdk}'" not in badging.splitlines() or "targetSdkVersion:'34'" not in badging.splitlines():
        raise ValueError(f"{apk.name}: unexpected minimum or target SDK")


def verify_signer(apk, tools, expected=None):
    info = subprocess.check_output([tools / "apksigner", "verify", "--verbose", "--print-certs", apk], text=True)
    signers = re.findall(r"^Signer #\d+ certificate SHA-256 digest: ([0-9a-fA-F]{64})$", info, re.MULTILINE)
    if len(signers) != 1 or (expected and signers[0].lower() != expected):
        raise ValueError(f"{apk.name}: signing certificate differs from the expected identity")
    return signers[0].lower()


def package(flavor, tools, destination):
    import base64
    import shutil

    label, app_id, min_sdk, expected_signer = DEVICES[flavor]
    release, version = metadata(flavor, "release")
    preview, preview_version = metadata(flavor, "debug")
    check_manifest(release, tools, app_id, version, min_sdk)
    check_manifest(preview, tools, "com.bluelayer.ci." + flavor, version, min_sdk)
    if any(version[k] != preview_version[k] for k in ("versionName", "versionCode")):
        raise ValueError("Release and CI preview versions differ")
    check_payload(release, flavor)
    check_payload(preview, flavor)

    destination.mkdir(parents=True, exist_ok=True)
    name = f"Bluelayer-{label}-{version['versionName']}"
    ci_apk = destination / f"{name}-ci.apk"
    shutil.copyfile(preview, ci_apk)
    ci_signer = verify_signer(ci_apk, tools)
    secrets = {key: os.environ.get(key, "") for key in ("KEYSTORE_B64", "STORE_PASSWORD", "KEY_ALIAS", "KEY_PASSWORD")}
    if any(secrets.values()):
        if not all(secrets[key] for key in ("KEYSTORE_B64", "STORE_PASSWORD", "KEY_ALIAS")):
            raise ValueError(f"{label}: incomplete GitHub signing secrets")
        final = destination / f"{name}-universal.apk"
        with tempfile.TemporaryDirectory() as tmp:
            keystore = Path(tmp) / "release.keystore"
            keystore.write_bytes(base64.b64decode("".join(secrets["KEYSTORE_B64"].split()), validate=True))
            keystore.chmod(0o600)
            env = dict(os.environ, KEY_PASSWORD=secrets["KEY_PASSWORD"] or secrets["STORE_PASSWORD"])
            subprocess.run([tools / "apksigner", "sign", "--ks", keystore, "--ks-key-alias", secrets["KEY_ALIAS"],
                            "--ks-pass", "env:STORE_PASSWORD", "--key-pass", "env:KEY_PASSWORD",
                            "--v4-signing-enabled", "false", "--out", final, release], check=True, env=env)
        verify_signer(final, tools, expected_signer)
        status = "已用原发布证书签名"
    else:
        final = destination / f"{name}-universal-unsigned.apk"
        shutil.copyfile(release, final)
        status = "待使用原发布证书签名"
    (destination / "SHA256SUMS").write_text("".join(f"{sha256(p)}  {p.name}\n" for p in (final, ci_apk)))
    summary = f"- {label} {version['versionName']}（API {min_sdk}+，四种 ABI）。{final.name} {status}。{ci_apk.name} 可并装，CI 证书 SHA-256 为 `{ci_signer}`。\n"
    print(summary.strip())
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as log:
            log.write(summary)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("flavor", choices=DEVICES)
    parser.add_argument("--build-tools", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    package(args.flavor, args.build_tools.resolve(), args.out.resolve())
