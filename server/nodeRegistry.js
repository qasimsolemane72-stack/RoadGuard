import { slugify } from './lib/geo.js';

/**
 * Static routing table: which physical node owns which locality / city /
 * state. In a real deployment each entry would be a different machine (or
 * container) running server/nodes/regionalServer.js with its own PORT.
 *
 * URLs resolve from environment variables (NODE_*_URL) when configured
 * (such as in Docker Compose networks or multi-host deployments) and
 * fall back to localhost ports for local development.
 */
export const NODE_REGISTRY = {
  localities: {
    'ballygunge': process.env.NODE_BALLYGUNGE_URL || 'http://localhost:4101',
    'salt-lake': process.env.NODE_SALT_LAKE_URL || 'http://localhost:4102',
    'shibpur': process.env.NODE_SHIBPUR_URL || 'http://localhost:4103',
  },
  cities: {
    'kolkata': process.env.NODE_KOLKATA_URL || 'http://localhost:4201',
    'howrah': process.env.NODE_HOWRAH_URL || 'http://localhost:4202',
  },
  states: {
    'west-bengal': process.env.NODE_WEST_BENGAL_URL || 'http://localhost:4301',
  },
};

export function localityNodeFor(locality) {
  return NODE_REGISTRY.localities[slugify(locality)] || null;
}

export function cityNodeFor(city) {
  return NODE_REGISTRY.cities[slugify(city)] || null;
}

export function stateNodeFor(state) {
  return NODE_REGISTRY.states[slugify(state)] || null;
}
