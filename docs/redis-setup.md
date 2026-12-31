# Redis on WSL: setup and application connection

Redis stores runtime sessions and the latest live value for every device node. PostgreSQL/TimescaleDB remains the historian source of truth.

## 1. Install Ubuntu and Redis

In elevated Windows PowerShell, install WSL only if it is not already installed:

```powershell
wsl --install -d Ubuntu
```

Open Ubuntu, create your Linux user, then run:

```bash
sudo apt update
sudo apt install -y redis-server
redis-server --version
```

## 2. Enable systemd in WSL

Create or edit `/etc/wsl.conf` in Ubuntu:

```ini
[boot]
systemd=true
```

Back in Windows PowerShell, restart the WSL virtual machine:

```powershell
wsl --shutdown
wsl -d Ubuntu
```

Then enable the Redis service in Ubuntu:

```bash
sudo systemctl enable --now redis-server
sudo systemctl status redis-server --no-pager
```

## 3. Configure Redis safely

Edit `/etc/redis/redis.conf` and set or confirm these values:

```conf
bind 127.0.0.1 ::1
protected-mode yes
port 6379
requirepass REPLACE_WITH_A_LONG_RANDOM_SECRET

appendonly yes
appendfsync everysec

maxmemory 4gb
maxmemory-policy noeviction
```

Choose `maxmemory` based on the server's available RAM; do not allow Redis to evict active sessions or live state. Keep Redis bound to loopback. If edge devices are not on the same Windows server, expose only Telemetry Service through a firewall/reverse proxy; do not expose Redis.

Restart and verify:

```bash
sudo systemctl restart redis-server
REDISCLI_AUTH='REPLACE_WITH_A_LONG_RANDOM_SECRET' redis-cli ping
```

The result must be `PONG`.

## 4. Configure the Node.js services

Set this in both service `.env` files:

```dotenv
REDIS_URL=redis://:REPLACE_WITH_A_LONG_RANDOM_SECRET@127.0.0.1:6379/0
```

The application creates separate command, publisher, and subscriber connections. It uses these key groups:

| Key pattern                                           | Purpose                                        |
| ----------------------------------------------------- | ---------------------------------------------- |
| `historian:session:{sessionId}`                       | Runtime authorization/session state            |
| `historian:live:v1:plant:{plantId}:device:{deviceId}` | Latest value and timestamp by `device_node_id` |
| `historian:live:v1:channel:{plantId}:{deviceId}`      | Pub/Sub live UI updates                        |

After a Redis restart, live hashes can be rebuilt from the latest TimescaleDB point for each configured node. Current sessions cannot be rebuilt and users must sign in again; this is expected and safe.
