'use strict';
// Sign-in routes handle the trusted-device cookie: a browser may only call them from our
// own sites. Requests without an Origin header are not browsers acting for a visitor.

const ORIGINS = new Set([
    'https://www.esencialmentepsicologia.com',
    'https://esencialmentepsicologia.com',
    'https://esencialmentepsicologia-gpdf.vercel.app'
]);
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

module.exports = (req, res, next) => {
    const origin = req.get('origin');
    const configured = (process.env.CLIENT_ORIGINS || '').split(',').map(item => item.trim());
    if (!origin || ORIGINS.has(origin) || configured.includes(origin) ||
        (process.env.NODE_ENV !== 'production' && LOCAL.test(origin))) {
        return next();
    }
    return res.status(403).json({ message: 'Origen no permitido' });
};
