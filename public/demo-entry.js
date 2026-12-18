import { start } from './app.js';
import { LocalApi } from './local-api.js';
start(new LocalApi()).catch((e) => { document.body.innerHTML = '<pre style="padding:20px;color:#c9372c">' + e.stack + '</pre>'; });
