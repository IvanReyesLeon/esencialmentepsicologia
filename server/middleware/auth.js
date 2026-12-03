const jwt = require('jsonwebtoken');
const { findSessionUser } = require('../services/security/store');

// A signed token is not enough: its session must still be open in the database.
const auth = async (req, res, next) => {
  const token = req.header('Authorization')?.replace('Bearer ', '');
  if (!token) {
    return res.status(401).json({ message: 'No token, authorization denied' });
  }
  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
  } catch (error) {
    return res.status(401).json({ message: 'Token is not valid', code: 'SESSION_ENDED' });
  }
  try {
    const user = typeof decoded.sid === 'string' && await findSessionUser(decoded.userId, decoded.sid);
    if (!user) {
      return res.status(401).json({ message: 'La sesión ha terminado. Vuelve a iniciar sesión.', code: 'SESSION_ENDED' });
    }
    req.user = user;
    next();
  } catch (error) {
    console.error('Session check failed:', error.message);
    res.status(503).json({ message: 'No se ha podido comprobar la sesión. Inténtalo de nuevo.' });
  }
};

const admin = (req, res, next) => {
  if (req.user && req.user.role === 'admin') {
    next();
  } else {
    res.status(403).json({ message: 'Admin access required' });
  }
};

/** Critical operations: the session must have confirmed password and email code minutes ago. */
const recentlyVerified = (req, res, next) => {
  if (req.user?.elevated_until && new Date(req.user.elevated_until) > new Date()) return next();
  return res.status(403).json({ message: 'Confirma tu identidad en la pestaña Seguridad y vuelve a intentarlo.', code: 'STEP_UP_REQUIRED' });
};

// Public listings that reveal unpublished content when a query flag is present.
const adminWhen = isPrivate => (req, res, next) => isPrivate(req)
  ? auth(req, res, () => admin(req, res, next))
  : next();

module.exports = auth;
module.exports.adminWhen = adminWhen;
module.exports.auth = auth;
module.exports.admin = admin;
module.exports.recentlyVerified = recentlyVerified;
