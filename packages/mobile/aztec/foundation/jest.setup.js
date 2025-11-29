import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { dirname } from 'path';

// Make require available in ES module environment for tests
global.require = createRequire(import.meta.url);

// Make __dirname and __filename available in ES module environment
global.__filename = fileURLToPath(import.meta.url);
global.__dirname = dirname(global.__filename); 