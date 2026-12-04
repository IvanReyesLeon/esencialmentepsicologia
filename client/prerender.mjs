
import puppeteer from 'puppeteer';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

// Fix __dirname in ESM
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3333;
const BASE_URL = `http://localhost:${PORT}`;
const BUILD_DIR = path.join(__dirname, 'build');
const TEMPLATE_DIR = path.join(__dirname, 'seo-templates');
const tariffPage = createRequire(import.meta.url)('./api/tariff-page.js');

// Pages with public tariffs are rendered per request by api/tariff-page.js. They
// leave the static output, which would otherwise take precedence over the rewrite.
function publishTariffTemplates() {
    const pages = [
        { source: 'terapia-online/index.html', target: 'terapia-online.html', hasSlot: text => tariffPage.CARDS_SLOT.test(text) },
        { source: 'llms-full.txt', target: 'llms-full.txt', hasSlot: text => text.includes(tariffPage.LLMS_SENTENCE) }
    ];
    for (const page of pages) {
        const source = path.join(BUILD_DIR, page.source);
        if (!page.hasSlot(fs.readFileSync(source, 'utf8'))) throw new Error(`${page.source} has no tariff slot`);
        fs.mkdirSync(TEMPLATE_DIR, { recursive: true });
        fs.copyFileSync(source, path.join(TEMPLATE_DIR, page.target));
        fs.rmSync(source);
        console.log(`✅ Tariff template: seo-templates/${page.target}`);
    }
}
const SITE_URL = 'https://www.esencialmentepsicologia.com';

const ROUTES = [
    '/',
    '/servicios',
    '/terapia-online',
    '/terapeutas',
    '/contacto',
    '/talleres',
    '/donde-estamos',
    '/blog',
    '/psicologo-valles-occidental',
    '/psicologo-cerdanyola-del-valles',
    '/psicologo-sabadell',
    '/psicologo-sant-cugat',
    '/psicologo-rubi',
    '/psicologo-terrassa',
    '/psicologo-barbera-del-valles'
];

// Especialidades: derivadas del SSOT (specialties.index.json), solo las publicadas.
// Añadir una especialidad nueva y marcarla published:true basta para que entre aquí.
try {
    const specialtiesIndexPath = path.join(__dirname, 'src', 'data', 'specialties.index.json');
    const specialtiesIndex = JSON.parse(fs.readFileSync(specialtiesIndexPath, 'utf-8'));
    const publishedSlugs = specialtiesIndex.filter(s => s.published).map(s => s.slug);
    ROUTES.push('/especialidades', ...publishedSlugs.map(slug => `/especialidades/${slug}`));
    console.log(`✅ Added /especialidades + ${publishedSlugs.length} published specialties to prerender queue.`);
} catch (error) {
    console.warn('⚠️ Could not read specialties.index.json for prerender:', error.message);
}

// Simple MIME types
const MIMES = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.ico': 'image/x-icon',
    '.svg': 'image/svg+xml'
};

async function fetchDynamicRoutes() {
    try {
        console.log('🔄 Fetching dynamic blog posts...');
        let response;
        try {
            response = await fetch('http://localhost:3001/api/posts');
            if (!response.ok) throw new Error('Local API not available');
        } catch {
            response = await fetch('https://www.esencialmentepsicologia.com/api/posts');
        }
        if (!response.ok) throw new Error('API not available');
        const posts = await response.json();

        posts.forEach(post => {
            if (post.slug) {
                ROUTES.push(`/blog/${post.slug}`);
            }
        });
        console.log(`✅ Added ${posts.length} blog posts to prerender queue.`);
    } catch (error) {
        console.warn('⚠️ Could not fetch blog posts for prerendering.');
        console.warn(`Error: ${error.message}`);
    }
}

async function prerender() {
    await fetchDynamicRoutes();
    console.log('🚀 Starting custom prerender (Native HTTP)...');

    // 1. Verify build exists
    if (!fs.existsSync(BUILD_DIR)) {
        console.error('❌ Build directory not found. Run "npm run build" first.');
        process.exit(1);
    }

    // 2. Start native static server
    const server = http.createServer((req, res) => {
        try {
            // Normalize path
            let requestPath = req.url.split('?')[0]; // simple ignore query
            let filePath = path.join(BUILD_DIR, requestPath);

            // Basic security
            if (!filePath.startsWith(BUILD_DIR)) {
                res.writeHead(403);
                res.end();
                return;
            }

            // Check if file exists
            let fileExists = fs.existsSync(filePath) && fs.lstatSync(filePath).isFile();

            // SPA Fallback Logic
            // If file doesn't exist and it looks like a route (no extension or not found), serve index.html
            // But we want to let Puppeteer find assets (js/css)
            if (!fileExists) {
                if (path.extname(requestPath) === '') {
                    // It's a route, serve index.html
                    filePath = path.join(BUILD_DIR, 'index.html');
                    fileExists = true;
                } else {
                    // Missing asset
                    res.writeHead(404);
                    res.end();
                    return;
                }
            }

            // Serve file
            if (fileExists) {
                const ext = path.extname(filePath);
                const contentType = MIMES[ext] || 'application/octet-stream';
                res.writeHead(200, { 'Content-Type': contentType });
                const stream = fs.createReadStream(filePath);
                stream.pipe(res);
                return;
            }

            res.writeHead(404);
            res.end();

        } catch (e) {
            console.error('Server error:', e);
            res.writeHead(500);
            res.end();
        }
    });

    server.listen(PORT, () => {
        console.log(`📡 Static server running on port ${PORT}`);
    });

    let browser;
    let failures = 0;


    try {
        // 3. Launch Puppeteer (with Vercel detection)
        try {
            if (process.env.VERCEL) {
                console.log('☁️  Running on Vercel - using @sparticuz/chromium');
                const chromium = (await import('@sparticuz/chromium')).default;
                const puppeteerCore = (await import('puppeteer-core')).default;

                browser = await puppeteerCore.launch({
                    args: chromium.args,
                    defaultViewport: chromium.defaultViewport,
                    executablePath: await chromium.executablePath(),
                    headless: chromium.headless,
                    ignoreHTTPSErrors: true,
                });
            } else {
                console.log('💻 Running locally - using standard Puppeteer');
                browser = await puppeteer.launch({
                    headless: true,
                    args: [
                        '--no-sandbox',
                        '--disable-setuid-sandbox',
                        '--disable-dev-shm-usage',
                        '--disable-gpu'
                    ]
                });
            }
        } catch (launchError) {
            console.warn('⚠️ Unable to launch Puppeteer. This is common in CI environments (Vercel/Netlify) lacking shared libraries.');
            console.warn('⚠️ Error details:', launchError.message);
            console.warn('⚠️ Skipping prerender phase. The site will be served as a standard SPA.');
            process.exit(0); // Soft fail to allow deployment
        }

        for (const route of ROUTES) {
            try {
                console.log(`Processing: ${route}...`);
                const page = await browser.newPage();

                // Optimize: Block non-essential resources
                await page.setRequestInterception(true);
                page.on('request', (req) => {
                    const resourceType = req.resourceType();
                    const url = req.url();
                    // Block images, media, fonts, and google maps/analytics to speed up.
                    // Tariffs are never baked into the static HTML: a change made in
                    // administration must not wait for a new build.
                    if (
                        url.includes('/api/pricing') ||
                        ['image', 'media', 'font'].includes(resourceType) ||
                        url.includes('google-analytics') ||
                        url.includes('googletagmanager') ||
                        url.includes('google.com/maps')
                    ) {
                        req.abort();
                    } else {
                        req.continue();
                    }
                });

                // Set viewport
                await page.setViewport({ width: 1280, height: 800 });

                // Custom Timeout for heavy pages
                const isHeavyPage = route.includes('/servicios') || route.includes('/terapeutas') || route.startsWith('/especialidades');
                const timeout = isHeavyPage ? 60000 : 30000;

                // Go to URL
                await page.goto(`${BASE_URL}${route}`, {
                    waitUntil: 'networkidle2', // Looser condition
                    timeout: timeout
                });

                // 4. WAIT condition (Robustness)
                // Global Wait
                await page.waitForFunction(() => document.title.length > 5, { timeout: timeout });

                // Route Specific Waits
                if (route === '/servicios') {
                    // Wait for pricing grid OR no pricing message OR just the hero
                    await page.waitForFunction(
                        () => document.querySelector('.pricing-grid') || document.querySelector('.no-pricing') || document.querySelector('h1'),
                        { timeout: timeout }
                    );
                } else if (route === '/terapeutas') {
                    await page.waitForFunction(
                        () => document.querySelector('.therapists-grid') || document.querySelector('.no-therapists') || document.querySelector('h1'),
                        { timeout: timeout }
                    );
                } else if (route.startsWith('/especialidades/')) {
                    // Esperar a que la tarifa dinámica (si aplica) resuelva, o al contenido general
                    await page.waitForFunction(
                        () => document.querySelector('.specialty-pricing-box') ? !document.querySelector('.specialty-pricing-box')?.textContent.includes('Cargando') : document.querySelector('h1'),
                        { timeout: timeout }
                    );
                } else {
                    // Default: Wait for root content (existing logic)
                    await page.waitForSelector('#root div', { timeout: timeout });
                }

                // Small delay to ensure render settling
                await new Promise(r => setTimeout(r, 1000));

                // 5. Extract HTML
                let html = await page.evaluate(() => {
                    return '<!DOCTYPE html>' + document.documentElement.outerHTML;
                });

                // 5.1 Inject canonical URL for SEO
                const canonicalUrl = route === '/' ? `${SITE_URL}/` : `${SITE_URL}${route}`;
                const canonicalTag = `<link rel="canonical" href="${canonicalUrl}">`;

                // Remove any existing canonical (from React Helmet) and add proper one
                html = html.replace(/<link rel="canonical"[^>]*>/gi, '');
                html = html.replace('</head>', `${canonicalTag}</head>`);

                // 5.2 Inject route-specific meta description for landing pages
                const ROUTE_DESCRIPTIONS = {
                    '/terapia-online': 'Terapia psicológica online por videollamada para toda España con psicólogos colegiados. Tratamiento de ansiedad, trauma, EMDR y terapia individual o de pareja.'
                };
                if (ROUTE_DESCRIPTIONS[route]) {
                    html = html.replace(/<meta name="description"[^>]*>/gi, '');
                    html = html.replace('</head>', `<meta name="description" content="${ROUTE_DESCRIPTIONS[route]}"></head>`);
                }

                // 6. Save to file
                let outputPath;
                if (route === '/') {
                    outputPath = path.join(BUILD_DIR, 'index.html');
                } else {
                    const cleanRoute = route.substring(1);
                    const routeDir = path.join(BUILD_DIR, cleanRoute);

                    if (!fs.existsSync(routeDir)) {
                        fs.mkdirSync(routeDir, { recursive: true });
                    }
                    outputPath = path.join(routeDir, 'index.html');
                }

                fs.writeFileSync(outputPath, html);
                console.log(`✅ Saved: ${route} -> ${outputPath}`);
                await page.close();

            } catch (err) {
                console.error(`❌ Failed route: ${route}`, err.message);
                failures++;
                const pages = await browser.pages();
                if (pages.length > 1) await pages[pages.length - 1].close();
            }
        }

    } catch (err) {
        console.error('❌ Critical Puppeteer error:', err);
        process.exit(1);
    } finally {
        if (browser) await browser.close();
        server.close();
        console.log(`🏁 Prerender finished. Failures: ${failures}`);

        // Copy index.html to admin routes for SPA routing (admin is not prerendered)
        const adminRoutes = ['admin', 'admin/dashboard'];
        for (const route of adminRoutes) {
            try {
                const routeDir = path.join(BUILD_DIR, route);
                if (!fs.existsSync(routeDir)) {
                    fs.mkdirSync(routeDir, { recursive: true });
                }
                fs.copyFileSync(
                    path.join(BUILD_DIR, 'index.html'),
                    path.join(routeDir, 'index.html')
                );
                console.log(`✅ Copied index.html to ${route}/ for SPA routing`);
            } catch (adminErr) {
                console.warn(`⚠️ Could not copy ${route}/index.html:`, adminErr.message);
            }
        }

        try {
            publishTariffTemplates();
        } catch (templateError) {
            console.error('❌ Tariff templates:', templateError.message);
            process.exit(1);
        }

        // Copy vercel.json to build/ for Vercel config
        try {
            const vercelJsonSrc = path.join(__dirname, 'vercel.json');
            const vercelJsonDest = path.join(BUILD_DIR, 'vercel.json');
            if (fs.existsSync(vercelJsonSrc)) {
                fs.copyFileSync(vercelJsonSrc, vercelJsonDest);
                console.log('✅ Copied vercel.json to build/');
            }
        } catch (vercelErr) {
            console.warn('⚠️ Could not copy vercel.json:', vercelErr.message);
        }

        if (failures >= 3) {
            console.error('❌ Too many failures. Exiting with error.');
            process.exit(1);
        } else if (failures > 0) {
            console.warn('⚠️ Completed with warnings.');
            process.exit(0); // Allow soft fail
        } else {
            console.log('✨ Success!');
            process.exit(0);
        }
    }
}

prerender();
