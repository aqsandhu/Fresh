// PUBLIC ARTICLE ROUTES — info, blog posts and offers for the website and the
// customer app. Mounted at /api/articles; writing lives under /api/admin/articles.
import { Router } from 'express';
import { getPublicArticle, listPublicArticles } from '../controllers/article.controller';

const router = Router();

router.get('/', listPublicArticles);
router.get('/:slug', getPublicArticle);

export default router;
