import { useEffect, useState } from 'react';
import { api } from '../api/client';

const LEVEL_LABEL = { state: 'State node', city: 'City node', locality: 'Locality node' };
const TIER_ORDER = ['states', 'cities', 'localities'];
const TIER_TITLE = { states: 'State tier', cities: 'City tier', localities: 'Locality tier (absorbs citizen report traffic)' };

function NodeCard({ node }) {
  const up = node.status === 'up';
  return (
    <div className="panel fleet-card" style={{ padding: 18 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div>
          <span className="overline">{LEVEL_LABEL[node.level]}</span>
          <h2 style={{ textTransform: 'capitalize' }}>{node.slug.replace(/-/g, ' ')}</h2>
        </div>
        <b className={`status ${up ? 'resolved' : 'open'}`}>
          <span
            style={{
              display: 'inline-block', width: 7, height: 7, borderRadius: '50%',
              background: up ? 'var(--green)' : 'var(--red)',
              boxShadow: up ? '0 0 8px var(--green)' : '0 0 8px var(--red)',
              marginRight: 6,
            }}
          />
          {up ? 'Online' : 'Unreachable'}
        </b>
      </div>
      <p style={{ color: '#728ba3', fontSize: 10, margin: '10px 0 0' }}>{node.url}</p>
      <p style={{ color: '#728ba3', fontSize: 10, margin: '4px 0 0' }}>
        Requests handled: <b style={{ color: '#eaf4ff' }}>{up ? node.requestCount ?? 0 : '—'}</b>
      </p>
    </div>
  );
}

export default function Topology() {
  const [topology, setTopology] = useState(null);
  const [error, setError] = useState(null);
  const [reconcileMsg, setReconcileMsg] = useState(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const data = await api.getTopology();
        if (!cancelled) { setTopology(data); setError(null); }
      } catch (err) {
        if (!cancelled) setError(err.message);
      }
    }
    load();
    const interval = setInterval(load, 4000);
    return () => { cancelled = true; clearInterval(interval); };
  }, []);

  async function triggerReconcile(slug) {
    try {
      const res = await api.reconcileLocality(slug);
      setReconcileMsg(`Replayed ${res.replayed} event(s) to ${slug} (${res.remaining} remaining).`);
      const fresh = await api.getTopology();
      setTopology(fresh);
    } catch (err) {
      setReconcileMsg(`Reconciliation failed: ${err.message}`);
    }
  }

  const totalNodes = topology ? TIER_ORDER.reduce((n, t) => n + topology[t].length, 0) : 0;
  const onlineNodes = topology ? TIER_ORDER.reduce((n, t) => n + topology[t].filter((x) => x.status === 'up').length, 0) : 0;
  const infra = topology?.infrastructure;
  const recon = topology?.reconciliation;

  return (
    <section id="topology" className="page generic active">
      <div className="page-head">
        <div>
          <span className="overline">DECENTRALIZED BACKEND · REDIS + FAILOVER OUTBOX</span>
          <h1>Node Topology</h1>
          <p>Live status of the locality → city → state node hierarchy, Redis sliding-window rate limiter, locality read cache, and post-failover reconciliation log.</p>
        </div>
      </div>

      {error && <div className="panel" style={{ padding: 16, marginBottom: 14, color: '#ff7182' }}>Can't reach the gateway's topology endpoint: {error}</div>}
      {reconcileMsg && <div className="panel" style={{ padding: 12, marginBottom: 14, color: '#7dd3fc', fontSize: 12 }}>{reconcileMsg}</div>}

      {topology && (
        <div className="panel" style={{ padding: '14px 18px', marginBottom: 16, display: 'flex', flexWrap: 'wrap', gap: 28 }}>
          <div><span className="overline">NODES ONLINE</span><h2 style={{ margin: '4px 0 0' }}>{onlineNodes} / {totalNodes}</h2></div>
          <div>
            <span className="overline">REDIS LAYER</span>
            <h2 style={{ margin: '4px 0 0', color: infra?.redis?.connected ? 'var(--green)' : '#fbbf24' }}>
              {infra?.redis?.connected ? 'Connected' : 'Memory Fallback'}
            </h2>
          </div>
          <div>
            <span className="overline">CACHE HIT RATE</span>
            <h2 style={{ margin: '4px 0 0' }}>
              {infra?.cache ? `${infra.cache.hitRatePct}%` : '0%'}
              <small style={{ fontSize: 11, color: '#7890aa', marginLeft: 6 }}>
                ({infra?.cache?.hits ?? 0}H / {infra?.cache?.misses ?? 0}M · TTL {infra?.cache?.ttlSec ?? 30}s)
              </small>
            </h2>
          </div>
          <div>
            <span className="overline">GEO DEDUPE</span>
            <h2 style={{ margin: '4px 0 0' }}>
              {infra?.dedupe ? `${infra.dedupe.radiusMeters}m / ${infra.dedupe.windowSec}s` : '15m / 60s'}
            </h2>
          </div>
          <div>
            <span className="overline">FAILOVER OUTBOX</span>
            <h2 style={{ margin: '4px 0 0', color: (recon?.totalPending ?? 0) > 0 ? '#fbbf24' : 'var(--green)' }}>
              {recon?.totalPending ?? 0} pending
              <small style={{ fontSize: 11, color: '#7890aa', marginLeft: 6 }}>
                ({recon?.totalReplayed ?? 0} replayed)
              </small>
            </h2>
          </div>
        </div>
      )}

      {recon && recon.totalPending > 0 && (
        <div className="panel" style={{ padding: 14, marginBottom: 18, display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
          <span style={{ color: '#fbbf24', fontSize: 12 }}>Pending post-failover reconciliation:</span>
          {Object.entries(recon.pendingByLocality || {}).map(([slug, count]) => (
            <button key={slug} className="tiny" onClick={() => triggerReconcile(slug)}>
              Replay {count} → {slug}
            </button>
          ))}
        </div>
      )}

      {topology && TIER_ORDER.map((tier) => (
        topology[tier].length > 0 && (
          <div key={tier} style={{ marginBottom: 22 }}>
            <p style={{ color: '#7890aa', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 10 }}>{TIER_TITLE[tier]}</p>
            <div className="fleet-cards">
              {topology[tier].map((node) => <NodeCard key={node.url} node={node} />)}
            </div>
          </div>
        )
      ))}

      <div className="panel" style={{ padding: 16, color: '#728ba3', fontSize: 10 }}>
        Any locality not listed above has no dedicated node yet and falls back to being handled centrally by the gateway — nothing breaks, it just isn't decentralized yet. Start the full hierarchy with <code>npm run dev:decentralized</code>.
      </div>
    </section>
  );
}
