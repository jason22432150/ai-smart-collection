#!/usr/bin/env python3
"""One-time, exact-ref cleanup of previously merged PR branches. Main only."""
import json
import os
import subprocess
import sys

REPO = "jason22432150/ai-smart-collection"
# Snapshot reviewed against GitHub merged PR heads; never discover arbitrary deletion targets.
TARGETS = [
  {
    "number": 45,
    "branch": "feat/auth-03b-access-token",
    "sha": "162fad23496cc4866fb4f3ebab2b7401612c8e4e"
  },
  {
    "number": 44,
    "branch": "feat/auth-03a-atomic-email-session",
    "sha": "f3cdce6a9d785ab0ab40390d48f910050810f1e7"
  },
  {
    "number": 43,
    "branch": "feat/auth-02e4-password-blocklist",
    "sha": "9fe46125b0fb1e69d19b196e1228284674d8101b"
  },
  {
    "number": 42,
    "branch": "feat/auth-02e3-mail-request-queue",
    "sha": "21cdb93f865dda9d7f9c3a6fa92233fd25258e22"
  },
  {
    "number": 41,
    "branch": "feat/auth-02e2-redis-smtp-adapters",
    "sha": "d261c3e91e0e906ee871a7087bd82e648095b8b4"
  },
  {
    "number": 40,
    "branch": "feat/auth-02e1-distributed-rate-limit",
    "sha": "eda708959b3f1765c4c2c133f3c60cfc4b63ed67"
  },
  {
    "number": 39,
    "branch": "feat/auth-02d-password-reset",
    "sha": "cb85dde6bbf0a1f02b595efc3ce1c3c66fc866c6"
  },
  {
    "number": 38,
    "branch": "feat/auth-02c-safe-email-activation",
    "sha": "21f6a6641abdf735d27bdcadd8fa88b8ecbe42d9"
  },
  {
    "number": 37,
    "branch": "feat/auth-02b-email-password-core",
    "sha": "cdb3e8e80705aaef9b7889ffbe0c5d638ce51300"
  },
  {
    "number": 36,
    "branch": "feat/auth-02a-email-verification-tokens",
    "sha": "eae3c1cf7ea3f651424be16bd1f7ff81654e6012"
  },
  {
    "number": 34,
    "branch": "feat/auth-03-refresh-session-engine",
    "sha": "9ab6f163b954c4507fa143553eede79d1c269a33"
  },
  {
    "number": 32,
    "branch": "feat/auth-01-identity-schema",
    "sha": "756f8ff6fd405486ed5e4d7d04c9e73e700e1753"
  },
  {
    "number": 30,
    "branch": "fix/m0-demo-auth-fail-closed",
    "sha": "c9dd90d00fe2fcb6a48fd196a2beba574173845c"
  },
  {
    "number": 29,
    "branch": "test/m0-ios-simulator-install-launch",
    "sha": "0bce58b14aabb48134657725d4e0dff230f3473b"
  },
  {
    "number": 28,
    "branch": "test/m0-postgres-upgrade-preservation",
    "sha": "338244077c7545f1591ac5fd1b0531caf819b9cc"
  },
  {
    "number": 27,
    "branch": "docs/m0-openapi-idempotency-contract",
    "sha": "6d5800cec2a6fdcd2d7b00d839ec12d2b3e2f693"
  },
  {
    "number": 26,
    "branch": "feat/m0-request-id-idempotency",
    "sha": "93abdf520629dde2def62b850445d2ea5f60d2f7"
  },
  {
    "number": 24,
    "branch": "fix/m0-sync-network-timeout",
    "sha": "d13fe5c20ce2ad8ba3f82b9dd4c2644ffc8fd5b1"
  },
  {
    "number": 23,
    "branch": "docs/m0-real-device-acceptance-playbook",
    "sha": "6842787da58af4c3c6146215f421f1655ed8881c"
  },
  {
    "number": 22,
    "branch": "test/m0-android-emulator-share-smoke",
    "sha": "273fb562d6226685cfa69edee5c32698743dd72b"
  },
  {
    "number": 21,
    "branch": "ci/m0-qa-apk-main-branch",
    "sha": "a2a17ceb543f28c44f60761c268ac1edfea2a9eb"
  },
  {
    "number": 20,
    "branch": "test/m0-offline-recovery-queue-contract",
    "sha": "6bf222ed5f691c3ba537e45628d9dc5487e08c0f"
  },
  {
    "number": 19,
    "branch": "ci/m0-standalone-android-qa-apk",
    "sha": "aa9f24cc0cff1bfaee174c1986a89fa7661bc6d8"
  },
  {
    "number": 18,
    "branch": "docs/auth-identity-migration-plan",
    "sha": "43c51c8abcd3766c68acaa90638abbe8716d0ba9"
  },
  {
    "number": 17,
    "branch": "feat/m0-foreground-auto-sync",
    "sha": "c161b963cf045e59313c9da1ce6f43a935b4ccd8"
  },
  {
    "number": 16,
    "branch": "test/m0-ios-share-extension-contract",
    "sha": "33fb0f22c5df711c1ec9d7d5e3ae397b1a8c8c48"
  },
  {
    "number": 15,
    "branch": "ci/m0-android-share-manifest-guard",
    "sha": "972191ee2c219a9330d03b84138fbae1c6ccfbe1"
  },
  {
    "number": 14,
    "branch": "ci/m0-ios-simulator-development-build",
    "sha": "d07452239b8d89634dc8085a2307ee519279efb4"
  },
  {
    "number": 13,
    "branch": "feat/m0-android-development-build-ci",
    "sha": "dd49174c3c166d3ff35ffe4aa856238a157fc349"
  },
  {
    "number": 12,
    "branch": "fix/m0-docker-lockfile-ci",
    "sha": "fd800f9926a373458d5e52fec25ac4433ba8a5d0"
  },
  {
    "number": 10,
    "branch": "chore/lockfile-bootstrap-46130230187",
    "sha": "3d10c3f059342106fc3750e545f7c56801c5e05a"
  },
  {
    "number": 9,
    "branch": "fix/m0-share-sync-ci-coverage",
    "sha": "42c270c97eb386a73aae14474a64c436c101a1b3"
  }
]
def run(*args):
    return subprocess.check_output(args, text=True).strip()
def api(path):
    return json.loads(run("gh", "api", path))
def main():
    if os.environ.get("GITHUB_REPOSITORY") != REPO or os.environ.get("GITHUB_EVENT_NAME") != "push" or os.environ.get("GITHUB_REF") != "refs/heads/main":
        raise RuntimeError("cleanup must run on canonical main push")
    # Fail closed if the history or PR state cannot be checked.
    open_prs = json.loads(run("gh", "api", "--paginate", "--slurp", f"repos/{REPO}/pulls?state=open&per_page=100"))
    used = {p[side]["ref"] for page in open_prs for p in page for side in ("head", "base") if (p[side].get("repo") or {}).get("full_name") == REPO}
    deleted = skipped = 0
    for target in TARGETS:
        name, expected = target["branch"], target["sha"]
        if name == "main" or name in used:
            print(f"SKIP protected or open PR: {name}")
            skipped += 1
            continue
        pr = api(f"repos/{REPO}/pulls/{target['number']}")
        if not (pr.get("merged") and pr["base"]["ref"] == "main" and
                (pr["head"].get("repo") or {}).get("full_name") == REPO and
                pr["head"]["ref"] == name and pr["head"]["sha"] == expected and
                pr.get("merge_commit_sha")):
            print(f"SKIP changed PR: {name}")
            skipped += 1
            continue
        ref = "refs/heads/" + name
        subprocess.run(["git", "check-ref-format", ref], check=True)
        current = run("git", "ls-remote", "--heads", "origin", ref)
        if not current:
            print(f"SKIP already absent: {name}")
            skipped += 1
            continue
        if current.split() != [expected, ref] or subprocess.run(
                ["git", "merge-base", "--is-ancestor", pr["merge_commit_sha"], "HEAD"]).returncode != 0:
            print(f"SKIP changed ref or unmerged history: {name}")
            skipped += 1
            continue
        # Server-side compare-and-delete lease; never rewrite or force-update a branch.
        result = subprocess.run(["git", "push", "--porcelain", f"--force-with-lease={ref}:{expected}", "origin", ":" + ref])
        if result.returncode:
            raise RuntimeError(f"cleanup refused for {name}")
        deleted += 1
    print(f"MERGED_BRANCH_CLEANUP deleted={deleted} skipped={skipped}")
if __name__ == "__main__":
    main()
