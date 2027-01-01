# Hosting on Oracle Cloud (Always Free)

This moves the receptionist from Render to a free Oracle Cloud server. It takes about an hour the
first time. `scripts/oracle-setup.sh` does the server work; this page covers the clicks around it.

## Before you start: is it really free?

Oracle's **Always Free** resources cost nothing with no time limit, but know these points:

- **A card is needed to sign up.** Oracle uses it to check who you are. You are not charged for
  Always Free resources.
- **Idle servers can be reclaimed.** Oracle's documentation says an Always Free server whose CPU
  use stays below 20% (95th percentile) over 7 days may be stopped, after an email warning. The
  receptionist uses very little CPU, so this can happen. Ways to handle it:
  - Watch your email for Oracle's idle warning; a stopped server can usually be started again.
  - Many users upgrade the account to **Pay As You Go**, which keeps Always Free resources free and
    is widely reported to stop idle reclamation. Check Oracle's current Always Free documentation
    before relying on that, and if you upgrade, set a **budget alert** (Billing → Budgets) at a
    small amount so any accidental charge is caught.
  - Do not run fake CPU load to look busy.
- **Keep an off-site backup** (step 9). If the server is ever reclaimed, the database goes with it.
- **Free capacity can be "out of stock"** in a region. Step 2 has a fallback.

## 1. Sign up

1. Go to oracle.com/cloud/free and create an account.
2. Choose **India South (Hyderabad)** or **India West (Mumbai)** as the home region. It cannot be
   changed later, and Always Free servers can only be created in it.

## 2. Create the server

Compute → Instances → **Create instance**.

- **Image:** Canonical Ubuntu 24.04 (or 22.04).
- **Shape:** Ampere → **VM.Standard.A1.Flex**, 1 OCPU and 6 GB memory (shows "Always Free
  eligible"). If it says out of capacity, use AMD **VM.Standard.E2.1.Micro** instead (also Always
  Free; smaller, but enough; the script adds swap).
- **Networking:** create a new virtual cloud network with a **public subnet**, and keep
  **Assign a public IPv4 address** on.
- **SSH keys:** choose **Generate a key pair** and **download the private key**. Keep it safe: it
  is the only way into the server.
- Click **Create** and note the **Public IP address** when it is running.

## 3. Open ports 80 and 443

Instance page → the **subnet** link → **Security Lists** → the default list → **Add Ingress Rules**:

| Source CIDR | IP protocol | Destination port |
|---|---|---|
| `0.0.0.0/0` | TCP | `80` |
| `0.0.0.0/0` | TCP | `443` |

(The setup script opens the same ports in the server's own firewall.)

## 4. Connect to the server

From Windows PowerShell (replace the file name and IP):

```powershell
icacls "C:\Users\<you>\Downloads\ssh-key.key" /inheritance:r /grant:r "$($env:USERNAME):R"
ssh -i "C:\Users\<you>\Downloads\ssh-key.key" ubuntu@<public-ip>
```

Type `yes` the first time. You can also use **Cloud Shell** (the `>_` icon in the Oracle console).

## 5. Let the server read the private repository

On the server:

```bash
ssh-keygen -t ed25519 -f ~/.ssh/receptionist_deploy -N "" -C "oracle-server"
printf 'Host github.com\n  IdentityFile ~/.ssh/receptionist_deploy\n  IdentitiesOnly yes\n' >> ~/.ssh/config
cat ~/.ssh/receptionist_deploy.pub
```

Copy the line it prints. On GitHub: the repository → **Settings → Deploy keys → Add deploy key**,
paste it, name it "Oracle server", and leave **Allow write access off**. This key is public; the
private half never leaves the server.

## 6. Download the code and run the setup

```bash
git clone git@github.com:rajuerladinny/clinic-whatsapp-receptionist.git
sudo bash clinic-whatsapp-receptionist/scripts/oracle-setup.sh
```

Type `yes` if asked to trust github.com. If you own a domain that already points at this server's
IP, add it at the end of the second command. Otherwise the script uses `<ip>.sslip.io`, which
works with HTTPS straight away. At the end it prints the web address and the next steps.

## 7. Fill in the settings

```bash
sudo nano /etc/receptionist.env
```

Copy the values from Render's Environment page (Render keeps them while the service is
suspended): `ANTHROPIC_API_KEY`, `WHATSAPP_TOKEN`, `WHATSAPP_APP_SECRET`, `OPERATOR_PHONES`,
`OPERATOR_NAME`, `PRIVACY_EMAIL`, and the website details. The script created a **new**
`WHATSAPP_VERIFY_TOKEN`; keep it (you enter it in Meta in step 10) or paste Render's old one.
Quote values with spaces: `OPERATOR_NAME="Raju Tech Solutions"`.

Save with Ctrl+O, Enter, Ctrl+X, then:

```bash
sudo systemctl restart receptionist
```

Open `https://<your address>/health` in a browser. It should show `"ok": true`. The first visit can
take a minute while the HTTPS certificate is issued.

## 8. Add the clinic and your sign-in

New installations start in standby. Existing installations keep their environment file.
Check `DEMO_MODE=false`, `HOSTING_PROVIDER="Oracle Cloud"` and the standby setting.
For an existing clinic, follow the [host cutover guide](HOST-CUTOVER.md) to migrate
its records and sign-ins. For a new clinic, prepare a private profile below.

```bash
cp ~/clinic-whatsapp-receptionist/clinics/example-clinic.json ~/smile-dental.json
nano ~/smile-dental.json
```

Choose a unique clinic `id`. Set `phoneNumberId` (and `businessAccountId`) to the WhatsApp number's IDs from Meta, change the
clinic details, and set `dashboardKey` to a long random value (`openssl rand -base64 24` prints
one). Then:

```bash
receptionist-run add-clinic ~/smile-dental.json
receptionist-run add-staff <clinic-id> <your-mobile-with-91> "<your name>" --owner
```

`add-staff` prints a private one-time link. It works after activation. Once the old host
is stopped or in standby and the database checks pass, set `STANDBY_MODE=false` on
the selected host, restart the service and finish owner setup.

## 9. Off-site backup (recommended)

The server keeps 7 nightly backups in `/var/lib/receptionist/backups`, but they are lost if the
server is. Add the `BACKUP_S3_*` and `BACKUP_ENCRYPTION_KEY` settings (for example a free
Cloudflare R2 bucket; see README) to `/etc/receptionist.env` and restart. Test with
`receptionist-run backup`.

## 10. Point Meta at the new server

- **WhatsApp → Configuration → Webhook → Edit:** callback URL `https://<your address>/webhook`,
  verify token = `WHATSAPP_VERIFY_TOKEN` from `/etc/receptionist.env`. Verify and save, and check
  **messages** is still subscribed.
- **App settings → Basic:** Privacy Policy URL `https://<your address>/privacy`, data deletion
  URL `https://<your address>/data-deletion`. Save.

Run `receptionist-run preflight <clinic-id>` after setting the actual backup expiry
and confirming the published privacy pages.

## 11. Finish

- Preserve the old service and its disk for rollback until operator sign-off. Check billing separately.
- If you later buy a domain: point its A record at the server's IP, then run
  `sudo bash ~/clinic-whatsapp-receptionist/scripts/oracle-setup.sh yourdomain.in` again, and
  update the three Meta URLs.

## Everyday commands

| Task | Command |
|---|---|
| Install the latest version from GitHub | `receptionist-update` |
| Live logs | `sudo journalctl -u receptionist -f` |
| Restart | `sudo systemctl restart receptionist` |
| Change settings | `sudo nano /etc/receptionist.env`, then restart |
| Go-live checks | `receptionist-run preflight <clinic-id>` |
| Backup now | `receptionist-run backup` |
| Delete a patient's data | `receptionist-run delete-patient <clinic-id> <number>` (add `--yes`) |
