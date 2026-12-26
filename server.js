const express = require('express');
const path = require('path');
const dotenv = require('dotenv');
const session = require('express-session');
const { logError } = require('./services/safeLog');

dotenv.config({path:path.join(__dirname,'.env')});
const paymentStatus=require('./config/payment').validate();
if(!paymentStatus.configured)console.warn('Razorpay unavailable: configure '+paymentStatus.missing.join(', ')+' in the hosting service environment.');
if(process.env.NODE_ENV==='production' && !process.env.SESSION_SECRET) throw new Error('SESSION_SECRET must be configured in production.');

const app = express();
app.locals.dualSizes = require('./services/dualSizeService');
app.locals.optionIllustrations = require('./services/optionIllustrations');
app.locals.adminNavigation = require('./config/adminNavigation');
app.locals.jsonLd = require('./services/seoService').jsonLd;
Object.assign(app.locals, require('./config/features').helpers());
app.locals.featureSettings = require('./config/features').defaults;
const port = process.env.PORT || 3000;
if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);

// View engine setup
app.set('view engine', 'ejs');
require('./services/websiteContent').install();
app.set('views', path.join(__dirname, 'views'));
const { normalize, cssVariables } = require('./config/appearance');
app.use((req,res,next)=>{
  res.locals.siteSettings=normalize();res.locals.themeVariables=cssVariables(res.locals.siteSettings);
  res.locals.isAdminPage=req.path.startsWith('/admin');
  next();
});

// Static assets
if (process.env.AEP_ISOLATED_MEDIA_TEST === '1') {
  const mediaId = process.env.AEP_MEDIA_TEST_ID || '';

  if (!/^[a-z0-9_-]{8,50}$/.test(mediaId)) {
    throw new Error('Invalid isolated media ID');
  }

  const isolatedMediaDir = path.join(
    __dirname,
    'private',
    'verification',
    'isolated-media',
    mediaId,
    'published'
  );

  const setNoStoreHeaders = res => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
  };

  app.use(
    '/uploads/products',
    express.static(isolatedMediaDir, {
      fallthrough: false,
      index: false,
      dotfiles: 'deny',
      cacheControl: false,
      setHeaders: setNoStoreHeaders
    })
  );
} else {
  app.use(
    '/uploads/products',
    express.static(path.join(__dirname, 'public', 'uploads', 'products'), {
      index: false,
      dotfiles: 'deny',
      cacheControl: false,
      setHeaders: res => {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');
      }
    })
  );
}

// Legacy technical pattern-piece PNGs stay on disk, but are not public assets.
app.use('/images/gallery', (req, res) => res.sendStatus(404));
app.use(express.static(path.join(__dirname, 'public')));

// Verify the exact signed bytes before JSON parsing or session middleware.
app.post('/checkout/razorpay-webhook', express.raw({type:'application/json',limit:'256kb'}), require('./controllers/checkoutController').postRazorpayWebhook);
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
// AEP_MONGO7_SESSION
const isProduction = process.env.NODE_ENV === 'production';

if (isProduction && !process.env.MONGODB_URI) {
  throw new Error('MONGODB_URI is required for production sessions');
}

if (isProduction && !process.env.SESSION_SECRET) {
  throw new Error('SESSION_SECRET is required in production');
}

const sessionConfig = {
  secret: process.env.SESSION_SECRET || 'admin-session-secret',
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 60 * 60 * 1000,
    httpOnly: true,
    sameSite: 'lax',
    secure: isProduction ? 'auto' : false
  }
};

if (isProduction) {
  const Store = require('./services/mongoSessionStore');
  sessionConfig.store = new Store({
    uri: process.env.MONGODB_URI
  });
}

app.use(session(sessionConfig));
app.use(require('./middleware/leadProtection'));

const { getSiteSettings } = require('./services/siteSettingsService');
app.use(async (req, res, next) => {
  try {res.locals.siteSettings = await getSiteSettings();res.locals.themeVariables = cssVariables(res.locals.siteSettings);next();}
  catch(error){next(error);}
});

const noindexPath=/^\/(?:admin(?:\/|$)|login(?:\/|$)|account(?:\/|$)|cart(?:\/|$)|checkout(?:\/|$)|payment(?:\/|$)|receipts(?:\/|$)|downloads(?:\/|$)|my-courses(?:\/|$)|course-bookings(?:\/|$)|webinar-registrations(?:\/|$)|book-purchases(?:\/|$)|consultation-bookings(?:\/|$)|books\/[^/]+\/access(?:\/|$)|consulting\/[^/]+\/access(?:\/|$)|classes\/registration(?:\/|$)|enquiries\/thank-you(?:\/|$)|classes\/enquiry\/thank-you(?:\/|$))/;
// Phase 1 business pages reuse the existing store and enrollment flows.
app.use((req, res, next) => {
  const seo=require('./services/seoService'), origin=seo.siteOrigin();
  const noindex=noindexPath.test(req.path);
  if(noindex)res.set('X-Robots-Tag','noindex, nofollow');
  res.locals.currentPath = req.path;
  res.locals.canonicalUrl = origin&&!noindex ? origin + (req.path==='/patterns'?'/products':req.path) : '';
  res.locals.organizationData=seo.organization(res.locals.siteSettings);
  const section=req.path.slice(1);
  if(seo.pageDefaults[section]){res.locals.seoTitle=res.locals.siteSettings[section+'_seo_title'];res.locals.description=res.locals.siteSettings[section+'_seo_description'];}
  next();
});
app.use(async (req, res, next) => {
  try {
    const preview = req.query.content_preview === '1';
    if (preview && !req.session?.isAdmin) return res.sendStatus(403);
    const content = require('mongoose').connection.readyState === 1
      ? await require('./models/mongo/WebsiteContent').findOne({ key: 'default' }).lean() : null;
    res.locals.siteSettings = { ...res.locals.siteSettings };
    if (preview) {
      const settings = await require('./models/mongo/SiteSettings').findOne({ key: 'default' }).lean();
      res.locals.siteSettings = normalize({ ...res.locals.siteSettings, ...(settings?.appearance_draft || {}) });
      res.locals.themeVariables = cssVariables(res.locals.siteSettings);
    }
    res.locals.contentText = require('./services/websiteContent').textRenderer(content?.[preview ? 'draft' : 'published'] || {});
    if (preview) { res.set('Cache-Control', 'no-store'); res.set('X-Robots-Tag', 'noindex, nofollow'); }
    next();
  } catch (error) { next(error); }
});
app.use(require('./middleware/features').load, require('./middleware/features').guard);
app.use('/', require('./routes/customerAccount'));
app.use('/',require('./routes/seo'));
app.use('/', require('./routes/receipts'));
app.use('/', require('./routes/downloads'));
app.use('/', require('./routes/freePattern'));
app.use('/', require('./routes/freeClaim'));
app.use('/', require('./routes/rewards'));
app.use('/', require('./routes/subscriptions'));
app.use('/', require('./routes/bundles'));
app.use('/', require('./routes/digitalSecurity'));
app.use('/', require('./routes/phase6'));
app.use(require('./middleware/patternStorefront'));
app.use('/',require('./routes/patternUpdates'));
app.use('/', require('./routes/classEnquiries'));
app.use('/', require('./routes/paidAccess'));
app.use('/', require('./routes/learning'));
app.use('/', require('./routes/business'));

const { testConnection } = require('./config/db');
const { connect: connectMongo, getMongoStatus } = require('./config/mongo');
const checkoutRouter = require('./routes/checkout');


const adminRouter = require('./routes/admin');
const productsRouter = require('./routes/products');
const cartRouter = require('./routes/cart');
const classesRouter = require('./routes/classes');
const adminClassesRouter = require('./routes/adminClasses');
const adminSettingsRouter = require('./routes/adminSettings');
const adminFreeClaimsRouter = require('./routes/adminFreeClaims');

// Optional remote demo admin access restriction gate
if (process.env.REMOTE_ADMIN_ACCESS_KEY) {
  app.use('/admin', (req, res, next) => {
    if (req.query.access_key && req.query.access_key === process.env.REMOTE_ADMIN_ACCESS_KEY) {
      if (req.session) {
        req.session.remoteAdminAllowed = true;
        return req.session.save(() => {
          const cleanUrl = req.originalUrl.split('?')[0];
          return res.redirect(cleanUrl);
        });
      }
    }
    const isLoopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.ip);
    if (req.session?.remoteAdminAllowed || (isLoopback && !req.headers['x-forwarded-host'] && !req.headers['x-forwarded-for'])) {
      return next();
    }
    return res.status(403).send('<!DOCTYPE html><html><head><title>Access Restricted</title></head><body style="font-family:sans-serif;padding:50px;text-align:center;"><h2>403 Forbidden</h2><p>Remote Admin access is restricted. Valid owner access key required.</p></body></html>');
  });
}

// Mount admin router separately from customer routes
app.use('/admin/classes', adminClassesRouter);
app.use('/admin', require('./routes/adminFulfilment'));
app.use('/admin/seo', require('./routes/adminSeo'));
app.use('/admin/settings/features', require('./routes/adminFeatures'));
app.use('/admin', require('./routes/adminNotifications'));
app.use('/admin', require('./routes/adminPaidAccess'));
app.use('/admin/settings/appearance', require('./routes/adminAppearance'));
app.use('/admin/content', require('./routes/adminContent'));
app.use('/admin/settings', adminSettingsRouter);
app.use('/admin/free-claims', adminFreeClaimsRouter);
app.use('/admin/rewards', require('./routes/adminRewards'));
app.use('/admin/subscriptions', require('./routes/adminSubscriptions'));
app.use('/admin/profit-protection', require('./routes/adminProfitProtection'));
app.use('/admin/digital-security', require('./routes/adminDigitalSecurity'));
app.use('/admin', require('./routes/adminPhase6'));
app.use('/admin', require('./routes/adminLearning'));
app.use('/admin', require('./routes/adminBusiness'));
app.use('/admin', adminRouter);

// Mount products router (DB-backed)
app.use('/', productsRouter);
app.use('/', classesRouter);

// Keep simple pages
app.get('/about', (req, res) => res.render('about', {
  title:'About Apparels Easy Pattern | Garment Pattern Store',
  description:'Learn about Apparels Easy Pattern and its garment pattern formats, including digital files, physical patterns and trial samples.',
}));


// Mount cart router to handle cart display and actions
app.use('/', cartRouter);

// Mount checkout routes
app.use('/', checkoutRouter);

app.get('/api/health', async (req, res) => {
  const sqlOk = await testConnection();
  const mongoStatus = getMongoStatus();
  const mongoOk = mongoStatus === 'connected';

  let status = 'ok';
  if (!sqlOk && !mongoOk) {
    status = 'unhealthy';
  } else if (!sqlOk || !mongoOk) {
    status = 'degraded';
  }

  res.json({
    status,
    environment: process.env.NODE_ENV || 'unknown',
    database: {
      sql: sqlOk ? 'connected' : 'unavailable',
      mongodb: mongoStatus,
    },
  });
});

// 404 handler
require('./middleware/asyncErrors')(app._router);
app.use((req, res) => {
  res.status(404).render('error', { title: 'Page Not Found', message: 'The requested page could not be found.' });
});

// Error middleware
app.use((err, req, res, next) => {
  if(res.headersSent) return next(err);
  logError('Request failed:',err);
  const invalid=err.name==='CastError' || err.name==='ValidationError' || err.code===11000 || err.type==='entity.parse.failed';
  const status=invalid?400:err.type==='entity.too.large'?413:500;
  const message=invalid?'Please check the submitted values and try again.':status===413?'This submission is too large. Please shorten it and try again.':'Something went wrong. Please try again.';
  if(req.is('application/json') || req.path.startsWith('/api/') || req.get('Accept')?.includes('application/json')) return res.status(status).json({error:message});
  res.status(status).render('error', { title: status===500?'Server Error':'Unable to Complete Request', message });
});
async function startServer() {
  const httpServer = app.listen(port, () => {
    console.log(`Server running on http://localhost:${port}`);
  });

  httpServer.on('error', (err) => {
    console.error('HTTP server failed to start:', {
      code: err.code || 'UNKNOWN',
      message: err.message,
    });
  });

  async function connectMongoWithRetry() {
    try {
      await connectMongo();
      if (!stopNotifications) {
        stopNotifications = require('./services/notificationService').startWorker();
        httpServer.on('close', stopNotifications);
      }
    } catch (err) {
      console.error('MongoDB is unavailable; the web server will remain running and retry in 30 seconds.');
      setTimeout(connectMongoWithRetry, 30000);
    }
  }

  let stopNotifications;
  connectMongoWithRetry();
}

if (require.main === module) startServer();
module.exports = app;
