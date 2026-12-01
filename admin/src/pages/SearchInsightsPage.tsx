import { useCallback, useEffect, useState } from 'react';
import { config } from '../config';

interface QueryRow {
  query: string;
  count: number;
  visitors?: number;
  avgResults?: number;
  bestDistance?: number | null;
  lastSearchedAt: string;
}

interface Stats {
  days: number;
  totals: { searches: number; visitors: number; zeroResults: number; voice: number };
  topQueries: QueryRow[];
  zeroResults: QueryRow[];
  topDistance: { median: number | null; p90: number | null };
  thresholds: { maxDistance: number; margin: number };
  trending: { id: number; title: string; gallery: string[]; score: number }[];
}

interface Health {
  missingEmbeddings: { id: number; title: string }[];
  total: number;
}

const RANGES = [7, 30, 90];

const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function SearchInsightsPage() {
  const [days, setDays] = useState(30);
  const [stats, setStats] = useState<Stats | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [regenerating, setRegenerating] = useState<number | 'all' | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [s, h] = await Promise.all([
        fetch(`${config.apiUrl}/api/insights/stats?days=${days}`).then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
        fetch(`${config.apiUrl}/api/products/search-health`).then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
      ]);
      setStats(s);
      setHealth(h);
    } catch {
      setError('No se pudieron cargar las estadísticas.');
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => {
    load();
  }, [load]);

  const regenerate = async (id: number | 'all') => {
    setRegenerating(id);
    try {
      const url =
        id === 'all'
          ? `${config.apiUrl}/api/products/regenerate-embeddings`
          : `${config.apiUrl}/api/products/${id}/regenerate-embedding`;
      const res = await fetch(url, { method: 'POST' });
      if (!res.ok) throw new Error();
      await load();
    } catch {
      setError('No se pudo regenerar. Revisa la API key de OpenRouter en Configuración.');
    } finally {
      setRegenerating(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-800">Búsquedas</h1>
        <div className="flex gap-1 bg-white rounded-xl p-1 shadow-sm">
          {RANGES.map((d) => (
            <button
              key={d}
              onClick={() => setDays(d)}
              className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                days === d ? 'bg-gray-900 text-white' : 'text-gray-600 hover:bg-gray-100'
              }`}
            >
              {d} días
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm">{error}</div>
      )}

      {/* Productos que no aparecen en la búsqueda */}
      {health && health.total > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="font-semibold text-amber-900">
                {health.total} {health.total === 1 ? 'producto no aparece' : 'productos no aparecen'} en la búsqueda por significado
              </h2>
              <p className="text-sm text-amber-800 mt-1">
                No tienen embedding (falló al crearlos). Se encuentran por palabras, pero no por descripciones como "algo
                colorido para mi sala".
              </p>
            </div>
            <button
              onClick={() => regenerate('all')}
              disabled={regenerating !== null}
              className="shrink-0 px-4 py-2 bg-gray-900 text-white rounded-xl text-sm font-medium hover:bg-gray-800 disabled:opacity-50"
            >
              {regenerating === 'all' ? 'Regenerando…' : 'Regenerar todos'}
            </button>
          </div>
          <ul className="mt-3 divide-y divide-amber-200">
            {health.missingEmbeddings.slice(0, 20).map((p) => (
              <li key={p.id} className="flex items-center justify-between py-2 text-sm">
                <span className="text-amber-900">
                  #{p.id} · {p.title}
                </span>
                <button
                  onClick={() => regenerate(p.id)}
                  disabled={regenerating !== null}
                  className="text-amber-900 font-medium hover:underline disabled:opacity-50"
                >
                  {regenerating === p.id ? 'Regenerando…' : 'Regenerar'}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {loading && !stats ? (
        <div className="flex justify-center py-12">
          <div className="w-8 h-8 border-4 border-gray-900 border-t-transparent rounded-full animate-spin" />
        </div>
      ) : stats ? (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Card label="Búsquedas" value={stats.totals.searches} />
            <Card label="Visitantes que buscaron" value={stats.totals.visitors} />
            <Card
              label="Sin resultados"
              value={stats.totals.zeroResults}
              hint={stats.totals.searches ? `${Math.round((stats.totals.zeroResults / stats.totals.searches) * 100)}%` : undefined}
            />
            <Card label="Por voz" value={stats.totals.voice} />
          </div>

          <div className="grid lg:grid-cols-2 gap-6">
            <Table
              title="Lo más buscado"
              empty="Todavía no hay búsquedas en este periodo."
              rows={stats.topQueries}
              columns={[
                { label: 'Búsqueda', render: (r) => r.query },
                { label: 'Veces', render: (r) => r.count, align: 'right' },
                { label: 'Visitantes', render: (r) => r.visitors ?? 0, align: 'right' },
                { label: 'Resultados', render: (r) => r.avgResults ?? 0, align: 'right' },
              ]}
            />
            <Table
              title="Búsquedas sin resultados"
              subtitle="Lo que la gente busca y no encuentra: ideas de nuevos diseños."
              empty="Ninguna búsqueda se quedó sin resultados."
              rows={stats.zeroResults}
              columns={[
                { label: 'Búsqueda', render: (r) => r.query },
                { label: 'Veces', render: (r) => r.count, align: 'right' },
                { label: 'Última', render: (r) => formatDate(r.lastSearchedAt), align: 'right' },
              ]}
            />
          </div>

          <div className="bg-white rounded-2xl p-5 shadow-sm">
            <h2 className="font-semibold text-gray-800">Tendencias</h2>
            <p className="text-xs text-gray-500 mb-3">
              Cuadros con más interacción: vistas, clics desde la búsqueda, favoritos y pedidos por WhatsApp.
            </p>
            {stats.trending.length === 0 ? (
              <p className="text-sm text-gray-400">Aún no hay interacciones registradas.</p>
            ) : (
              <ul className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
                {stats.trending.map((p, i) => (
                  <li key={p.id} className="text-xs">
                    <div className="relative aspect-[3/4] rounded-xl overflow-hidden bg-gray-100">
                      <img src={p.gallery[1] || p.gallery[0]} alt={p.title} className="w-full h-full object-cover" loading="lazy" />
                      <span className="absolute top-1.5 left-1.5 bg-white/90 rounded-md px-1.5 py-0.5 font-medium">#{i + 1}</span>
                    </div>
                    <p className="mt-1 text-gray-700 line-clamp-1">{p.title}</p>
                    <p className="text-gray-400">{p.score} pts</p>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="bg-white rounded-2xl p-5 shadow-sm text-sm text-gray-600">
            <h2 className="font-semibold text-gray-800 mb-1">Calibración de la búsqueda por significado</h2>
            <p>
              Distancia del mejor resultado (0 = idéntico): mediana{' '}
              <strong>{stats.topDistance.median ?? '—'}</strong>, percentil 90 <strong>{stats.topDistance.p90 ?? '—'}</strong>.
              Umbral actual: <strong>{stats.thresholds.maxDistance}</strong> (margen {stats.thresholds.margin}). Si en
              "Búsquedas sin resultados" aparecen cosas que sí vendes, sube un poco el umbral en Configuración → Búsqueda; si
              aparecen resultados que no tienen relación, bájalo.
            </p>
          </div>
        </>
      ) : null}
    </div>
  );
}

function Card({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div className="bg-white rounded-2xl p-4 shadow-sm">
      <p className="text-xs text-gray-500">{label}</p>
      <p className="text-2xl font-bold text-gray-900 mt-1">
        {value}
        {hint && <span className="ml-2 text-sm font-medium text-gray-400">{hint}</span>}
      </p>
    </div>
  );
}

function Table({
  title,
  subtitle,
  empty,
  rows,
  columns,
}: {
  title: string;
  subtitle?: string;
  empty: string;
  rows: QueryRow[];
  columns: { label: string; render: (r: QueryRow) => React.ReactNode; align?: 'right' }[];
}) {
  return (
    <div className="bg-white rounded-2xl p-5 shadow-sm">
      <h2 className="font-semibold text-gray-800">{title}</h2>
      {subtitle && <p className="text-xs text-gray-500">{subtitle}</p>}
      {rows.length === 0 ? (
        <p className="text-sm text-gray-400 mt-3">{empty}</p>
      ) : (
        <div className="mt-3 max-h-96 overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="text-xs text-gray-500 sticky top-0 bg-white">
              <tr>
                {columns.map((c) => (
                  <th key={c.label} className={`py-2 font-medium ${c.align === 'right' ? 'text-right' : 'text-left'}`}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map((r) => (
                <tr key={r.query}>
                  {columns.map((c) => (
                    <td key={c.label} className={`py-2 ${c.align === 'right' ? 'text-right text-gray-500' : 'text-gray-800'}`}>
                      {c.render(r)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
