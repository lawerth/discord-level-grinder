# 💬 Discord Level Grinder

A multi-token Discord selfbot automation tool managed through a local web panel with persistent SQLite storage.

---

## 🔧 Features

* 🌐 **Built-in Web Panel** — Manage accounts, channels, message interval, and runtime controls from your browser
* 🔐 **Optional Panel Authentication** — First-time Setup Key protection and optional password login (safe for both localhost and VPS/VDS hosting)
* 🗄️ **Local SQLite Database** — Stores tokens, channels, settings, and cumulative statistics in `data/grinder.db` with no manual JSON/TXT editing required
* 📊 **Real-Time & Cumulative Stats** — Live SSE updates for active accounts, total messages sent, working time, memory usage, network status, rate limits, and per-account stats
* ⚡ **Live Configuration Updates** — Add/remove channels, change intervals, or add/replace/remove tokens without restarting the server
* 🧠 **Dynamic Sentence Generator** — Generates varied themed messages with grammar-aware templates and natural formatting
* ⚙️ **Per-Account Safeguards** — Rate-limited send queue, cache sweeping, custom status preservation, and automatic network outage detection
* 📝 **Silent Background Logging** — Runtime events are written to daily files in `logs/YYYY-MM-DD.log` while keeping terminal output clean

---

## 📦 Installation & Quick Start

```bash
git clone https://github.com/lawerth/discord-level-grinder.git
cd discord-level-grinder
npm install
npm start
```

1. Start the application with `npm start`.
2. Check the terminal for the panel URL (default `http://localhost:3000`) and your one-time **First-time Setup Key**.
3. Open the web panel in your browser, enter the **Setup Key**, and optionally create a panel password.
4. Add your Discord user token(s) in **Accounts**, add target channel ID(s) and set the interval in **Configuration**, then click **Start** on **Overview**.

---

## ⚙️ Runtime Options & Recovery

| Option / Command | Description |
| ---------------- | ----------- |
| `PORT` env var / `.env` | Override the listening HTTP port for the current run (default `3000`) |
| `HOST` env var / `.env` | Override the bind address (default `0.0.0.0`) |
| `npm run reset-password` | Clear the panel password and re-enable first-time Setup Key initialization |

You can also change the listening port and enable, update, or disable password protection anytime from the **Settings** tab in the web panel.

---

## 🚨 Disclaimer

This project is **for educational purposes only**. Using selfbots is against Discord’s Terms of Service and may result in account bans. The developer is **not responsible** for misuse.
