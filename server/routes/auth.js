import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { getUserByUsername } from '../db.js';
import { signToken, requireAuth } from '../middleware/auth.js';
import { authLimiter } from '../middleware/validation.js';

const router = Router();

router.post('/login', authLimiter, async (req, res, next) => {
  try {
    const { username, password } = req.body || {};
    if (!username || !password) return res.status(400).json({ error: 'username and password are required' });

    const user = await getUserByUsername(username);
    if (!user || !bcrypt.compareSync(password, user.passwordHash)) {
      return res.status(401).json({ error: 'Invalid username or password' });
    }

    const token = signToken(user);
    res.json({ token, user: { id: user.id, username: user.username, name: user.name, role: user.role } });
  } catch (err) { next(err); }
});

function isDemoLoginEnabled() {
  if (process.env.ENABLE_DEMO_LOGIN === 'false') return false;
  return process.env.ENABLE_DEMO_LOGIN === 'true' || process.env.NODE_ENV !== 'production';
}

router.get('/config', (_req, res) => {
  res.json({ demoEnabled: isDemoLoginEnabled() });
});

router.post('/demo', authLimiter, (_req, res) => {
  if (!isDemoLoginEnabled()) {
    return res.status(403).json({ error: 'Demo login is disabled on this server.' });
  }
  const demoUser = {
    id: 'demo-reviewer',
    username: 'demo-reviewer',
    name: 'Judge / Recruiter Demo',
    role: 'admin',
  };
  const token = signToken(demoUser);
  res.json({ token, user: demoUser });
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: { id: req.user.sub, username: req.user.username, name: req.user.name, role: req.user.role } });
});

export default router;
