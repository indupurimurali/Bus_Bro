import fs from 'node:fs';
import path from 'node:path';

const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
const chatId = process.env.TELEGRAM_CHAT_ID?.trim();
const message = process.env.ALERT_MESSAGE?.trim() || 'BUS_BRO monitoring alert triggered.';
const logPath = process.env.ALERT_LOG_PATH?.trim() || '';

if (!token || !chatId) {
  console.log('Telegram alert skipped: TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is not set.');
  process.exit(0);
}

const apiBase = `https://api.telegram.org/bot${token}`;

async function main() {
  // Send concise alert message first
  const msgRes = await fetch(`${apiBase}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text: message.slice(0, 3900),
      disable_web_page_preview: true,
    }),
  });
  if (!msgRes.ok) {
    throw new Error(`Telegram sendMessage failed with HTTP ${msgRes.status}`);
  }

  // Attach error log file if present
  if (logPath && fs.existsSync(logPath)) {
    const content = fs.readFileSync(logPath);
    const trimmed = content.length > 900_000 ? content.subarray(content.length - 900_000) : content;
    const form = new FormData();
    form.append('chat_id', chatId);
    form.append('caption', 'BUS_BRO monitoring error log');
    form.append('document', new Blob([trimmed], { type: 'text/plain' }), path.basename(logPath));

    const docRes = await fetch(`${apiBase}/sendDocument`, {
      method: 'POST',
      body: form,
    });
    if (!docRes.ok) {
      throw new Error(`Telegram sendDocument failed with HTTP ${docRes.status}`);
    }
  }

  console.log('Telegram alert sent successfully.');
}

main().catch((err) => {
  const safeMsg = err instanceof Error ? err.message : String(err);
  // Never echo bot tokens in logs
  console.error('Telegram alert error:', safeMsg.replaceAll(token, '[REDACTED]'));
  process.exit(1);
});
