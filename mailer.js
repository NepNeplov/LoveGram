import nodemailer from "nodemailer";
import dotenv from "dotenv";
dotenv.config();
function createTransport() {
  return nodemailer.createTransport({
    host:   process.env.SMTP_HOST || "smtp.gmail.com",
    port:   Number(process.env.SMTP_PORT) || 587,
    secure: process.env.SMTP_PORT === "465",
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });
}

const FROM    = process.env.SMTP_FROM || `LoveAI <${process.env.SMTP_USER}>`;
const APP_URL = process.env.APP_URL   || "http://localhost:3000";

/* ── Email Templates ── */
function baseTemplate(title, content) {
  return `<!DOCTYPE html>
<html lang="uk">
<head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width"/>
<style>
  body{margin:0;background:#f7f5f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#18181b}
  .wrap{max-width:480px;margin:40px auto;background:#fff;border-radius:18px;overflow:hidden;border:1px solid rgba(0,0,0,0.09)}
  .header{background:#c9446e;padding:28px 32px;text-align:center}
  .header svg{width:36px;height:36px;fill:white}
  .header h1{color:white;font-size:20px;font-weight:700;margin:10px 0 0;letter-spacing:-.3px}
  .body{padding:32px}
  .body p{font-size:15px;line-height:1.6;color:#444;margin:0 0 16px}
  .btn{display:inline-block;padding:13px 28px;background:#c9446e;color:white;border-radius:12px;text-decoration:none;font-weight:600;font-size:14px;margin:8px 0}
  .small{font-size:12px;color:#a1a1aa;margin-top:20px}
  .footer{background:#f2f0f4;padding:16px 32px;text-align:center;font-size:12px;color:#a1a1aa}
</style>
</head>
<body>
<div class="wrap">
  <div class="header">
    <svg viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
    <h1>${title}</h1>
  </div>
  <div class="body">${content}</div>
  <div class="footer">© LoveGram — месенджер з LoveAI ❤️ всередині</div>
</div>
</body>
</html>`;
}

/* ── Send Verification Email ── */
export async function sendVerificationEmail(email, username, token) {
  if (!process.env.SMTP_USER) {
    console.warn("⚠️  SMTP не налаштовано — пропускаємо verification email");
    console.log(`   Verify URL: ${APP_URL}/auth/verify?token=${token}`);
    return;
  }

  const url = `${APP_URL}/auth/verify?token=${token}`;
  const html = baseTemplate(
    "Підтвердження email — LoveGram",
    `<p>Привіт, <strong>${username}</strong>!</p>
     <p>Дякуємо за реєстрацію в LoveGram. Натисни кнопку нижче, щоб підтвердити свій email:</p>
     <a href="${url}" class="btn">✉️ Підтвердити email</a>
     <p class="small">Або скопіюй посилання:<br>${url}</p>
     <p class="small">Посилання дійсне 24 години. Якщо ти не реєструвався — проігноруй цей лист.</p>`
  );

  await createTransport().sendMail({
    from: FROM, to: email,
    subject: "Підтвердіть email — LoveGram",
    html,
  });

  console.log(`📧  Verification email → ${email}`);
}

/* ── Send Password Reset Email ── */
export async function sendPasswordResetEmail(email, username, token) {
  if (!process.env.SMTP_USER) {
    console.warn("⚠️  SMTP не налаштовано — пропускаємо reset email");
    console.log(`   Reset URL: ${APP_URL}/reset-password?token=${token}`);
    return;
  }

  const url = `${APP_URL}/reset-password?token=${token}`;
  const html = baseTemplate(
    "Відновлення пароля — LoveGram",
    `<p>Привіт, <strong>${username}</strong>!</p>
     <p>Ми отримали запит на відновлення пароля для твого акаунту LoveGram.</p>
     <a href="${url}" class="btn">🔑 Відновити пароль</a>
     <p class="small">Або скопіюй посилання:<br>${url}</p>
     <p class="small">Посилання дійсне 1 годину. Якщо ти не робив цей запит — проігноруй лист.</p>`
  );

  await createTransport().sendMail({
    from: FROM, to: email,
    subject: "Відновлення пароля — LoveGram",
    html,
  });

  console.log(`📧  Reset email → ${email}`);
}
