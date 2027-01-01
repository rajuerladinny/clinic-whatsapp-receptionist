# Milestone 2 · Prepare one active clinic host

Pick **one** active service, either Render or the Oracle VM. Record the operator, current commit, source and destination hostnames, maintenance window, backup location and rollback contact in the private operations log. Keep patient information, credentials and sign-in links out of GitHub.

## 1. Check both hosts before moving traffic

| Setting or check | Active service | Standby service |
|---|---|---|
| `STANDBY_MODE` | `false` | `true` |
| `DEMO_MODE` | `false` | `false` |
| `/health` | `scheduler: true`, `standby: false`, `demo: false` | `scheduler: false`, `standby: true` |
| Webhooks, dashboard and scheduled jobs | Enabled | HTTP 503 and no background jobs |
| Persistent database | One process per database | Server leaves the file untouched |

Use the host console to check older deployments that lack these health fields. Stop the old service if it cannot run in standby. Confirm no other PM2, systemd or scheduled task starts another copy. The SQLite lock only guards processes using the same database path on one disk. It cannot coordinate separate disks. Leave the lock file in place.

- Set `HOSTING_PROVIDER` to the actual host, plus `PUBLIC_BASE_URL`, `OPERATOR_NAME` and `PRIVACY_EMAIL`. Open `/privacy` and `/data-deletion` on each host.
- Check the local `BACKUP_KEEP` copy count. If using off-site storage, verify the bucket lifecycle rule and set `BACKUP_S3_RETENTION_DAYS` to the corresponding number. This setting only describes the rule.
- Keep the optional demo on a separate test deployment. It uses the repository's fictional example, a private in-memory database per browser session and no payment gateway. The configured AI provider can process messages. Use fictional details only.
- For an existing installation, review past demo records and upcoming reminders with staff before enabling sending. This change leaves historical data intact.

## 2. Preserve and compare data

For a new clinic with no prior records, start with an empty persistent directory and continue to step 3. For a migration, agree on a staff fallback during the maintenance window. Drain pending requests, put the source on standby and confirm writes have stopped. Keep its disk and settings intact.

Run on the source with its original database path and credentials. Replace the shell variables with private paths. The command-line tools use the configured database even in standby.

```bash
npm run backup
npm run verify-restore -- "$BACKUP_FILE"
```

The verifier restores a temporary copy, checks SQLite integrity and compares every application table and its rows with the source. It cleans up the copy and prints aggregate counts. Verify a downloaded encrypted copy too if off-site storage is enabled. Ensure sufficient temporary disk space. A mismatch can indicate writes after the snapshot. Investigate before continuing.

Transfer the verified backup securely. Keep the encryption key separate. Restore on the standby destination to a **new** file on its persistent disk.

```bash
npm run restore-backup -- "$BACKUP_FILE" "$NEW_DB"
npm run verify-restore -- "$BACKUP_FILE" "$NEW_DB"
```

Leave old database files with their own WAL, SHM and journal files. Point `DATABASE_PATH` at the verified new file. Review all changes since the backup, including deletions, staff access changes, payments and outgoing messages. Reapply any later deletion requests using the private deletion log and the procedure in [GO-LIVE.md](GO-LIVE.md). Never start the scheduler on a rehearsal copy.

## 3. Activate and verify

1. Confirm the old scheduler is stopped. Set `STANDBY_MODE=false` on the chosen host and restart one instance. Check the health fields above. A configured WhatsApp token alone does not verify delivery.
2. For a new clinic, load its private profile and create the first owner with `npm run add-staff -- <clinic-id> <mobile> "<name>" --owner`. Deliver the one-time link privately. Have the owner set a password and invite each staff member. For a restored clinic, verify existing accounts before issuing new invitations.
3. Check an owner and staff login. Verify the old shared dashboard key no longer grants access. Confirm the published contact, hosting provider and retention text with the operator.
4. Update the intended Meta webhook and public policy URLs, and the Razorpay webhook if enabled. Run `npm run preflight -- <clinic-id>` on the selected host. Check every failure before a controlled phone test. The optional test alert sends a real message.
5. Record the two health results, restore comparison, sign-in checks and test outcome without patient data. Confirm a single scheduled reminder in a controlled test and a successful backup before closing the milestone.

## Roll back

Put the destination on standby first. Preserve its database and review any new writes with staff. Reconcile those changes, including sent reminders and deletions, before reactivating the source. Restore the prior routing, verify both health responses and repeat the checks. Keep the previous service recoverable until the operator signs off.
