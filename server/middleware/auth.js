const jwt = require('jsonwebtoken');
const { findUserById } = require('../models/userQueries');

const auth = async (req, res, next) => {
  try {
    const token = req.header('Authorization')?.replace('Bearer ', '');

    if (!token) {
      return res.status(401).json({ message: 'No token, authorization denied' });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await findUserById(decoded.userId);

    if (!user || !user.is_active) {
      return res.status(401).json({ message: 'User not found or inactive' });
    }

    req.user = user;
    req.token = token;
    next();
  } catch (error) {
    console.error('Auth middleware error:', error);
    res.status(401).json({ message: 'Token is not valid' });
  }
};

const admin = (req, res, next) => {
  if (req.user && req.user.role === 'admin') {
    next();
  } else {
    res.status(403).json({ message: 'Admin access required' });
  }
};

// Public listings that reveal unpublished content when a query flag is present.
const adminWhen = isPrivate => (req, res, next) => isPrivate(req)
  ? auth(req, res, () => admin(req, res, next))
  : next();

module.exports = auth;
module.exports.adminWhen = adminWhen;
module.exports.auth = auth;
module.exports.admin = admin;
