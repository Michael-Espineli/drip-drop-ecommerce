const escapeHtml = value => String(value ?? '')
  .replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

const billingEmailDetails = rows => `
  <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px;line-height:20px;">
    ${rows.map(([label, value]) => `<tr>
      <th scope="row" align="left" style="padding:8px 10px;border-bottom:1px solid #d0dee7;color:#4f6575;font-weight:400;">${escapeHtml(label)}</th>
      <td align="right" style="padding:8px 10px;border-bottom:1px solid #d0dee7;color:#1e394e;font-weight:700;overflow-wrap:anywhere;">${escapeHtml(value)}</td>
    </tr>`).join('')}
  </table>`;

const billingEmailAmount = (label, amount, extraHtml = '') => `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#edf5fb;border:1px solid #d0dee7;border-radius:9px;margin-bottom:18px;">
    <tr><td style="padding:15px 16px;color:#1e394e;">
      <div style="font-size:12px;font-weight:700;color:#4f6575;">${escapeHtml(label)}</div>
      <div style="font-size:29px;line-height:35px;font-weight:700;">${escapeHtml(amount)}</div>
      ${extraHtml}
    </td></tr>
  </table>`;

const renderBillingEmail = ({ companyName, title, intro, content, actionUrl, actionLabel, afterAction = '' }) => `
  <!doctype html>
  <html lang="en">
  <head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
  <body style="margin:0;background:#f1f6fa;color:#151d23;font-family:Arial,Helvetica,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f6fa;">
      <tr><td align="center" style="padding:16px 10px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border:1px solid #d0dee7;border-radius:12px;">
          <tr><td style="padding:20px;background:#1e394e;border-radius:12px 12px 0 0;background-image:linear-gradient(90deg,#1E394E 42%,transparent 68%),repeating-radial-gradient(ellipse 138px 89px at 88% 54%,transparent 0 16px,#365970 16.25px 17px,transparent 17.5px 18.5px);">
            <table role="presentation" align="right" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 4px 14px;width:64px;">
                <tr><td align="center"><img src="https://dripdrop-poolapp.com/duck192.png" alt="" width="58" height="58" style="display:block;background:#E8F4FC;border:0;border-radius:50%;"></td></tr>
                <tr><td align="center" aria-hidden="true" style="color:#81B3DD;font-family:Arial,sans-serif;font-size:17px;line-height:7px;padding-top:6px;">&#8767;&#8767;<br>&#8767;&#8767;</td></tr>
            </table>
            <div style="font-size:12px;line-height:17px;letter-spacing:0.08em;text-transform:uppercase;color:#dceff9;font-weight:700;">${escapeHtml(companyName)}</div>
            <h1 style="margin:5px 0 0;color:#fff;font-size:24px;line-height:30px;">${escapeHtml(title)}</h1>
          </td></tr>
          <tr><td style="padding:20px;font-size:15px;line-height:22px;">
            ${intro ? `<p style="margin:0 0 16px;color:#4f6575;">${escapeHtml(intro)}</p>` : ''}
            ${content}
            <p style="margin:18px 0 0;"><a href="${escapeHtml(actionUrl)}"
              style="display:inline-block;background:#28649a;color:#fff;text-decoration:none;border-radius:7px;padding:11px 16px;font-weight:700;">${escapeHtml(actionLabel)}</a></p>
            ${afterAction}
          </td></tr>
          <tr><td style="border-top:1px solid #d0dee7;padding:12px 20px;color:#4f6575;font-size:12px;">${escapeHtml(companyName)} · Sent through Drip Drop</td></tr>
        </table>
      </td></tr>
    </table>
  </body>
  </html>`;

module.exports = { billingEmailAmount, billingEmailDetails, renderBillingEmail };
