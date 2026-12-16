// Adapter registry. Add a new source type by dropping a module here that exports fetchJobs(source).
import * as greenhouse from './greenhouse.js';
import * as lever from './lever.js';
import * as ashby from './ashby.js';
import * as careerpage from './careerpage.js';
import * as usajobs from './usajobs.js';
import * as demo from './demo.js';

export const adapters = { greenhouse, lever, ashby, careerpage, usajobs, demo };
