# Remote-SSH Acceptance Test (§五十五/§五十五)

Manual acceptance guide for Trainer's Remote-SSH support using any developer Linux SSH host (`<ssh-host>`). Automated tests must NOT depend on a private host.

## Prerequisites

- Local VS Code with the Trainer extension installed
- SSH config entry for your target Linux host (e.g., `<ssh-host>`)
- Remote host has python3 and git

## Automated Pre-check

```bash
# 1. Connectivity
ssh <ssh-host> echo "SSH_OK"

# 2. Environment
ssh <ssh-host> "python3 --version && node --version && git --version"

# 3. Disk space (need ≥500MB for Companion + sidecar)
ssh <ssh-host> "df -h / | tail -1"

# 4. Create test workspace
ssh <ssh-host> "mkdir -p /tmp/trainer-e2e && cd /tmp/trainer-e2e && git init && echo 'def hello(): return 42' > main.py"

# 5. Verify remote hash matches local (cross-machine consistency)
LOCAL=$(shasum -a 256 <<< 'def hello(): return 42' | cut -d' ' -f1)
REMOTE=$(ssh <ssh-host> "sha256sum /tmp/trainer-e2e/main.py" | cut -d' ' -f1)
[ "$LOCAL" = "$REMOTE" ] && echo "HASH_MATCH=YES"
```

## Manual E2E Flow

1. **Connect**: VS Code → Remote-SSH → Connect to Host → `<ssh-host>`
2. **Open project**: Open `/tmp/trainer-e2e` in VS Code
3. **Open Trainer**: Click the Trainer sidebar icon
4. **Provider restore**: Verify the provider is restored from local SecretStorage (no re-auth needed)
5. **Ask a question**: Type a message about the project in Coach
6. **Start practice**: Click a `[开始练习]` button or use a contextual action
7. **Edit remote file**: Modify a file in the Training view
8. **Verify remotely**: Click "验证当前文件" — must run on the remote (not local fallback)
9. **Evidence**: Check that evidence is recorded with the correct artifact hash
10. **Disconnect**: Close the Remote-SSH window — conversation and progress persist
11. **Reconnect**: Re-open the Remote-SSH window — conversation, training, attempt, and evidence are restored

## CI and installed-host acceptance

The verification workflow runs Layer 1 against an isolated localhost sshd on Ubuntu 22.04. For Layer 2, use the matching VSIX artifact from the release workflow and execute the manual flow above in a Remote-SSH window. Keep the completed steps, platform, VSIX version and observations with the acceptance results.

## Known Limitations

- Remote Companion must be installed on the remote extension host (Trainer → Settings → Workspace → Install Remote Support)
- Ensure the remote host has adequate free disk space (≥2 GB recommended)
- Python on the remote can be 3.10+ (sidecar requires 3.12+ and runs locally, not remotely)
