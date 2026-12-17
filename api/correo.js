// Envío de correos (códigos de verificación y de recuperación de clave) por SMTP.
// Configuración en el .env del servidor; sin SMTP_HOST el envío queda apagado y la app
// funciona igual (el administrador aprueba cuentas y pone contraseñas temporales).
//
//   SMTP_HOST=smtp.gmail.com  SMTP_PORT=587  SMTP_USUARIO=tucorreo@gmail.com
//   SMTP_CLAVE=(contraseña de aplicación; se escribe con read -rs, nunca en un chat)
//   CORREO_DE="Mi Biblioteca <tucorreo@gmail.com>"

const nodemailer = require('nodemailer');

const CORREO = /^[^\s@<>()[\]\\,;:"]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,24}$/i;

function correoValido(c) {
  return typeof c === 'string' && c.length <= 254 && CORREO.test(c.trim());
}

function crearCorreo(env = process.env, { transporte } = {}) {
  const host = String(env.SMTP_HOST || '').trim();
  const usuario = String(env.SMTP_USUARIO || '').trim();
  const de = String(env.CORREO_DE || usuario || '').trim();
  const t = transporte || (host && usuario && env.SMTP_CLAVE
    ? nodemailer.createTransport({
      host,
      port: Number(env.SMTP_PORT) || 587,
      secure: Number(env.SMTP_PORT) === 465,
      requireTLS: Number(env.SMTP_PORT) !== 465, // nunca mandar la clave sin cifrar
      auth: { user: usuario, pass: env.SMTP_CLAVE },
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
      disableFileAccess: true, disableUrlAccess: true,
    })
    : null);

  return {
    disponible: !!t,
    /** Solo texto plano, a una sola dirección validada. */
    async enviar({ para, asunto, texto }) {
      if (!t) throw new Error('correo no configurado');
      if (!correoValido(para)) throw new Error('correo de destino no válido');
      await t.sendMail({
        from: de, to: para.trim(),
        subject: String(asunto).replace(/[\r\n]+/g, ' ').slice(0, 150),
        text: String(texto).slice(0, 5000),
        disableFileAccess: true, disableUrlAccess: true,
      });
    },
  };
}

module.exports = { crearCorreo, correoValido };
