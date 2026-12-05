const { pathToFileURL } = require('node:url');

// Use Node's native loader for installed files outside Vite's project, including Windows TEMP paths with '#'.
module.exports = filename => import(pathToFileURL(filename).href);
