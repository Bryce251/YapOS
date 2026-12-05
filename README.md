# YapOS

The all-in-one operating system for your Yapin' server. Moderation, automod, welcomes, role menus and more, organized as **apps** that each server installs or uninstalls with `/apps`.

**YapOS 1.0 "Boot"** · System, Mod, Automod, Welcome, Roles, Levels, Tickets, Studio, Economy, Engage, Starboard, Wrapped, Tools, Voice, Games, Casino, Pocket.

## Run it

Needs Node.js 18 or newer (22+ so the live gateway is used; older versions fall back to long polling).

1. Copy `config.example.json` to `config.json` and paste your bot token (Settings → Developer → your bot → Token).
   Or set the `YAPPER_BOT_TOKEN` environment variable instead. The environment wins over the file.
2. Start it: double-click `start.bat` (it restarts the bot if it crashes), or run:

   ```bash
   npm start
   ```

3. In your server, run `/menu` for the home screen. Admins pick the mod log channel with `/mod log #mod-log`.

`config.json` and `data/` hold your token and your servers' settings. Keep them when you update; replace everything else.

## Commands

| App | Commands |
|---|---|
| System | `/menu` `/help` `/status` `/apps` `/yap` |
| Mod | `/mod` (also `/mod log`, `/mod log bans`, `/mod log server`, `/mod log members`, `/mod alerts`, `/mod modrole`) `/warn` `/timeout` `/kick` `/ban` `/purge` `/lock` `/unlock` `/case` |
| Automod | `/automod` |
| Welcome | `/welcome` (also `/welcome invite` for an invite link you can delete again) |
| Roles | `/roles` |
| Levels | `/rank` `/leaderboard` `/levels` (one level per person across every server, and one global leaderboard) |
| Tickets | `/ticket` `/tickets` |
| Studio | `/caption` `/gif` (works anywhere, no ffmpeg needed) |
| Economy | `/daily` `/beg` `/balance` `/shop` `/economy` (one 💎 Shards wallet that follows you to every server) |
| Engage | `/poll` `/giveaway` |
| Starboard | `/starboard` (react ⭐ to send great messages to a hall of fame) |
| Wrapped | `/wrapped` (your month: `/wrapped @sam`, `/wrapped server`, `/wrapped last`; admins: `/wrapped post #channel` for a monthly recap) |
| Tools | `/tag` (or type `!name`) `/embed` `/schedule` |
| Voice | `/voice` |
| Games | `/game` `/trivia` |
| Casino | `/casino` `/coinflip` `/dice` `/slots` `/blackjack` `/roulette` `/crash` (plays for 💎 Shards; needs Economy and stays off until an admin installs it) |
| Pocket | `/remind` `/afk` `/pocket` `/highlight` (also in DMs: `remind`, `note`, `todo`, `highlight`, `tz`, `afk`, `help`; react 💬 to bookmark a message) |

Shards and levels are global. Everyone has one 💎 Shards wallet and one level that follow them to every server, with a single leaderboard for both. The currency is always 💎 Shards, earn rates (daily, work, beg and XP) are one setting the bot owner looks after, and only the owner, or someone the owner allows, can hand out Shards. Each server still keeps its own shop, role rewards, level-up messages and no-XP channels.

51 commands in all. Every hub command opens a panel. Most also take typed shortcuts, like `/mod timeout @sam 10m spam`, and `/yap` understands plain words: `/yap timeout @sam 10m`.

## Give the bot a role

Put the bot's role **above** the roles it should manage or moderate, and tick what you use: Manage Messages, Kick, Ban, Timeout Members, Manage Roles, Manage Channels. If a permission is missing, the bot tells you which one in plain words.

| App | Needs |
|---|---|
| Mod | Kick, Ban (temporary bans too), Timeout Members, Manage Messages (purge), Manage Channels (lock, slowmode), View Audit Log (to show who did it in the mod log, and for deletion alerts) |
| Automod | Manage Messages; Timeout Members and Kick for those actions; Manage Roles for the raid lockdown (it changes @everyone, a testing feature) |
| Roles, Welcome, Levels | Manage Roles, with the bot's role above the roles it gives |
| Welcome | Create Invite (for `/welcome invite` links, a testing feature) |
| Tickets | Manage Channels and Manage Roles (private ticket channels) |
| Economy | Manage Roles only for shop items that give a role |
| Voice | Manage Channels, Manage Roles and Move Members, with the bot's role above the room roles |
| Engage, Starboard, Wrapped, Tools, Games, Casino | Send Messages and Embed Links in the channels they post to; Starboard also needs Read Message History |
| Pocket | Read Message History for 💬 bookmarks; reminders and highlights arrive by DM (highlights only from channels you can see) |

## Tests

```bash
npm test
```

Runs the whole bot offline against a simulated Yapin' server: messages, slash commands, clicks, joins and DMs.

## Config options

| Key (`config.json`) | Env var | Default |
|---|---|---|
| `token` | `YAPPER_BOT_TOKEN` | |
| `verified` | `YAPOS_VERIFIED` | `false` (300 messages/min once verified) |
| `ownerId` | `YAPOS_OWNER_ID` | |
| `dataDir` | `YAPOS_DATA_DIR` | `data` (use `/data` on Yapin' Bot hosting, the only folder kept when the code updates) |
| `gateway` | `YAPOS_GATEWAY` | `true` |
| | `YAPOS_STUDIO_RENDERER` | built in (set `ffmpeg` to use ffmpeg instead, with `YAPOS_FFMPEG` for its path) |
