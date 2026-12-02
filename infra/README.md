# PULSE on AWS

```
Users ──HTTPS──► CloudFront ──(VPC origin, private)──► EC2 t4g.small: nginx + FastAPI (2 workers)
                                                             │
                                                             ▼
                                              RDS PostgreSQL 16 (db.t4g.micro, encrypted, 7-day backups)
Secrets Manager: pulse/db-master, pulse/db-app, pulse/field-key, pulse/initial-default-password
```

| Stack | Holds | Notes |
| --- | --- | --- |
| `PulseData` | VPC (2 AZs, NAT instance), RDS, secrets, security groups | Termination protection; DB deletion protection; `pulse/field-key` is retained on delete |
| `PulseApp` | EC2 server, release bundle, CloudFront | Safe to redeploy; the server holds no data |

The server has no public IP and no SSH. Use **Session Manager** (EC2 console › Connect) for a shell.

## Deploy

```powershell
aws login                      # or configure a profile; CDK uses the default credentials
cd infra
npm install
npx cdk bootstrap              # first time per account/region (stacks deploy to us-east-2)
npm run diff                   # review
npm run deploy                 # builds the frontend, bundles the release, deploys both stacks
```

The first deploy takes about 20 minutes (RDS and CloudFront). The `PulseApp.Url` output is the site.

**First sign-in:** `jvathielil@jmbenefits.com` with the password stored in Secrets Manager under
`pulse/initial-default-password` (open it in the AWS console). It is also the default password for every
roster account until each person sets their own. The README's `Pulse@2026` does not work on AWS.

## Releasing a new version

`npm run deploy` again. If the code changed, the stack sends the server an SSM Run Command that installs the
new release (new venv, migrations, restart). Check it in Systems Manager › Run Command, or on the server:
`sudo journalctl -u pulse-api -n 100`. To reinstall manually: `sudo /opt/pulse/bin/pulse-update`.

Database changes go in `database/migrations/*.sql` (idempotent). Each runs once; applied names are kept in
`pulse.schema_migration`. A new database gets `schema.sql`, which already contains them.

## Adding the domain (production)

1. Request an ACM certificate **in us-east-1** for e.g. `pulse.example.com` and validate it in DNS.
2. `npx cdk deploy --all -c domainName=pulse.example.com -c certificateArn=arn:aws:acm:us-east-1:...`
3. Point a CNAME (or Route 53 alias) for the domain at the CloudFront domain name.

## Operations

* **Logs:** `journalctl -u pulse-api`, `journalctl -u 'pulse-job@*'`, `/var/log/nginx/`. RDS logs go to CloudWatch (30 days).
* **Jobs:** `pulse-notifications.timer` (every 15 min) and `pulse-holidays.timer` (daily) run one pass each.
* **Backups:** RDS automated backups, 7 days, point-in-time restore. Deleting `PulseData` leaves a final snapshot.
* **Patching:** `sudo dnf upgrade --releasever=latest -y` monthly (or Systems Manager Patch Manager). RDS minor versions update in the Sunday maintenance window.
* **Server replaced?** It reinstalls the current release from user data on first boot. The database is untouched.
