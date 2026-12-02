module.exports = (req, res, next) => {
  if (req.session && req.session.isAdmin) {
    res.locals.adminVoiceAuthorized = true;
    return next();
  }
  res.redirect('/admin/login');
};
