# WordPress

WordPress (`wordpress:7.2-php8.3-apache`) backed by a dedicated MariaDB LTS (`mariadb:12.3`) database container with persistent Docker volumes and raised upload/execution limits for large media and ~1 GB site migrations.

## Architecture & Persistence

- **Web container (`wordpress`):** Listens on container port `80`, published strictly on `127.0.0.1:8087` in production.
- **Database container (`wordpress-db`):** Dedicated `mariadb:12.3` instance on an isolated bridge network (`wordpress-net`, no host ports exposed) with `--max-allowed-packet=256M` and `MARIADB_AUTO_UPGRADE=1`.
- **Persistent volumes:**
  - `wordpress-data:/var/www/html` — WordPress core, `wp-config.php`, `wp-content/uploads`, themes, and plugins.
  - `wordpress-db-data:/var/lib/mysql` — MariaDB database files.
- **Credentials (`~/wordpress.env`):** Auto-generated on the VM (`0600`) on first deploy by [`infra/deploy.sh`](../../infra/deploy.sh), so **no GitHub Secrets are required**. The MariaDB root password is randomized independently via `MARIADB_RANDOM_ROOT_PASSWORD=1` and never stored in `~/wordpress.env`.

## Configured PHP, Apache & MariaDB Limits

| Setting | Value | Where |
|---|---|---|
| `upload_max_filesize` | `1536M` | [`php-uploads.ini`](php-uploads.ini) |
| `post_max_size` | `1600M` | [`php-uploads.ini`](php-uploads.ini) |
| `memory_limit` | `512M` | [`php-uploads.ini`](php-uploads.ini) |
| `max_execution_time` / `max_input_time` | `600` | [`php-uploads.ini`](php-uploads.ini) |
| `max_input_vars` | `5000` | [`php-uploads.ini`](php-uploads.ini) |
| Apache `LimitRequestBody` | `2147483647` (~2 GiB) | [`apache-limits.conf`](apache-limits.conf) |
| Apache `Timeout` | `600` | [`apache-limits.conf`](apache-limits.conf) |
| MariaDB `max_allowed_packet` | `256M` | [`infra/apps/wordpress.yaml`](../../infra/apps/wordpress.yaml) |

## One-Time Production Setup (Cloudflare Tunnel)

1. Deploy by merging to `main` (this builds `ghcr.io/gadol21/server/wordpress:latest`, creates `~/wordpress.env`, initializes `wordpress-data` and `wordpress-db-data`, and starts `wordpress-db` + `wordpress`).
2. In **Cloudflare Zero Trust → Networks → Tunnels**, add a **Public Hostname** for your domain:
   - **Service Type:** `HTTP`
   - **URL:** `localhost:8087`
   *(The official WordPress Docker `wp-config-docker.php` already inspects `HTTP_X_FORWARDED_PROTO` to handle HTTPS behind `cloudflared` without redirect loops.)*
3. Complete the initial WordPress setup or restore your backup (see below).

## Migrating a ~1 GB Existing Site

> [!IMPORTANT]
> **Cloudflare 100 MB upload limit:** Cloudflare Free and Pro plans cap a single HTTP `POST` request body at **100 MB** (`413 Request Entity Too Large`) before traffic even reaches Apache/PHP.

Use one of these three approaches to import a ~1 GB archive:

1. **Chunked migration plugin (browser upload):** Plugins such as **All-in-One WP Migration**, **WPvivid**, or **UpdraftPlus** split uploads into small chunks under 100 MB automatically.
2. **Copy the archive onto the VM with `scp` + `docker cp` (fastest, bypasses Cloudflare):**
   ```bash
   scp backup.wpress ubuntu@<vm-ip>:~/
   ssh ubuntu@<vm-ip> '
     docker cp ~/backup.wpress wordpress:/var/www/html/wp-content/ai1wm-backups/ &&
     docker exec wordpress chown -R www-data:www-data /var/www/html/wp-content/ai1wm-backups &&
     rm -f ~/backup.wpress
   '
   ```
   Then restore it directly from **Backups** inside `wp-admin`. *(Adjust the destination directory if using a different backup plugin.)*
3. **Temporary SSH port-forward (bypasses Cloudflare for single-request uploads):**
   ```bash
   ssh -L 8087:127.0.0.1:8087 ubuntu@<vm-ip>
   ```
   Then upload directly via `http://localhost:8087` (using Apache's ~2 GiB / PHP's 1.5 GiB limits).

> [!NOTE]
> If a manual migration overwrites `/var/www/html/wp-config.php`, make sure it keeps the `getenv_docker('WORDPRESS_DB_*', ...)` database config and the `HTTP_X_FORWARDED_PROTO` HTTPS detection block from the official Docker image's `wp-config-docker.php`.

## Operations

### Local Development
```bash
docker compose up --build
# Open http://localhost:8087
```

### Logs & Status on the VM
```bash
docker compose -f ~/infra/compose.yaml ps wordpress wordpress-db
docker compose -f ~/infra/compose.yaml logs -f wordpress wordpress-db
```

### WP-CLI One-Liner on the VM
```bash
docker run --rm --env-file ~/wordpress.env --volumes-from wordpress --network container:wordpress \
  wordpress:cli wp option get siteurl
```

### Backups on the VM
```bash
# Database dump
set -a && source ~/wordpress.env && set +a
docker exec wordpress-db mariadb-dump -u"$MARIADB_USER" -p"$MARIADB_PASSWORD" "$MARIADB_DATABASE" > wp-db.sql

# Files volume backup
docker run --rm -v wordpress-data:/data:ro -v "$PWD":/backup alpine \
  tar czf /backup/wp-files.tar.gz -C /data .
```
