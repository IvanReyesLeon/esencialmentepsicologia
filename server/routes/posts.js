const express = require('express');
const router = express.Router();
const postController = require('../controllers/postController');
const { auth, admin, adminWhen } = require('../middleware/auth');

const upload = require('../middleware/upload');

// Public routes
router.get('/', adminWhen(req => req.query.admin !== undefined), postController.getAllPosts);
router.get('/:slug', postController.getPostBySlug);

// Admin routes
router.post('/', auth, admin, upload.single('image'), postController.createPost);
router.put('/:id', auth, admin, upload.single('image'), postController.updatePost);
router.delete('/:id', auth, admin, postController.deletePost);

module.exports = router;
