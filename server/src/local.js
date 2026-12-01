import app from './index.js';
import { env } from './config/env.js';

app.listen(env.PORT, () => console.log(` API listens on ${env.PORT}`));
