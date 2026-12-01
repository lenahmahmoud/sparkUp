import routes from './routes/index.js';

export function createApp(app) {
  app.disable('x-powered-by');
  app.use('/api', routes);
  return app;
}
