'use strict';
// Security messages to the corporate address of an account. Codes and addresses are never logged.

const { Resend } = require('resend');

const FROM = 'Esencialmente Psicología <seguridad@esencialmentepsicologia.com>';

const escapeHtml = value => String(value).replace(/[&<>"']/g,
    character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));

async function deliver(message) {
    if (!process.env.RESEND_API_KEY) throw new Error('email delivery is not configured');
    const { error } = await new Resend(process.env.RESEND_API_KEY).emails.send({ from: FROM, ...message });
    if (error) throw new Error(`email provider rejected the message (${error.name || 'error'})`);
}

let transport = deliver;

const frame = body => `<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:16px;color:#333">${body}
<p style="font-size:12px;color:#888">Mensaje automático de seguridad de Esencialmente Psicología.</p></div>`;

const SITE = () => process.env.PUBLIC_SITE_URL || 'https://www.esencialmentepsicologia.com';

const button = (url, label) => `<p><a href="${escapeHtml(url)}" style="display:inline-block;background:#8B5A8B;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none">${escapeHtml(label)}</a></p>
<p style="font-size:12px;word-break:break-all">${escapeHtml(url)}</p>`;

const sendCode = (to, code, reason, account) => transport({
    to,
    subject: 'Tu código de verificación',
    html: frame(`<p>${escapeHtml(reason)}</p>
<p>Cuenta: <strong>${escapeHtml(account)}</strong></p>
<p style="font-size:32px;letter-spacing:6px;font-weight:bold">${escapeHtml(code)}</p>
<p>Caduca en 10 minutos y solo sirve una vez. No lo compartas con nadie.</p>
<p>Si no has sido tú, avisa a administración: alguien conoce tu contraseña.</p>`)
});

const sendPasswordChanged = (to, account) => transport({
    to,
    subject: 'Tu contraseña se ha cambiado',
    html: frame(`<p>La contraseña de la cuenta <strong>${escapeHtml(account)}</strong> se acaba de cambiar y se han cerrado las demás sesiones.</p>
<p>Si no has sido tú, avisa a administración inmediatamente.</p>`)
});

const sendAddressRemoved = (to, account) => transport({
    to,
    subject: 'Cambio del correo de seguridad',
    html: frame(`<p>Esta dirección ha dejado de ser el correo de seguridad de la cuenta <strong>${escapeHtml(account)}</strong>.</p>
<p>Si no lo esperabas, avisa a administración inmediatamente.</p>`)
});

// Tokens travel in the fragment, which browsers do not send to servers or their logs.
const sendAddressCheck = (to, account, token, hours) => transport({
    to,
    subject: 'Confirma tu correo de seguridad',
    html: frame(`<p>Administración quiere comprobar que este es el correo de seguridad de la cuenta <strong>${escapeHtml(account)}</strong>.</p>
${button(`${SITE()}/admin/verificar-correo#token=${token}`, 'Confirmar mi correo')}
<p>El enlace caduca en ${Number(hours)} horas y sirve una sola vez. Nunca te pediremos la contraseña por correo.</p>
<p>Si no reconoces esta cuenta, no pulses el enlace y avisa a administración.</p>`)
});

const sendInvitation = (to, { name, account, token, hours, calendarTag }) => transport({
    to,
    subject: 'Activa tu cuenta de Esencialmente Psicología',
    html: frame(`<p>Hola <strong>${escapeHtml(name)}</strong>,</p>
<p>Se ha creado tu cuenta en el portal de gestión. Tu identificador de acceso es <strong>${escapeHtml(account)}</strong>.</p>
${button(`${SITE()}/admin/activar#token=${token}`, 'Activar mi cuenta')}
<p>En ese enlace elegirás tu propia contraseña. Caduca en ${Number(hours)} horas y sirve una sola vez.</p>
${calendarTag ? `<p>Para que tus sesiones de Google Calendar se reconozcan, incluye tu etiqueta entre barras en el título: <code>/${escapeHtml(calendarTag)}/</code></p>` : ''}
<p>Si no esperabas este mensaje, ignóralo y avisa a administración.</p>`)
});

/** Tests replace the transport; production never calls this. */
const useTransport = replacement => { transport = replacement || deliver; };

module.exports = { sendAddressCheck, sendAddressRemoved, sendCode, sendInvitation, sendPasswordChanged, useTransport };
