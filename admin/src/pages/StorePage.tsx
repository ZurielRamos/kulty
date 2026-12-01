import { useEffect, useState } from 'react';
import { config } from '../config';

export function StorePage() {
  const [phone, setPhone] = useState('');
  const [instagram, setInstagram] = useState('');
  const [facebook, setFacebook] = useState('');
  const [tiktok, setTiktok] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [success, setSuccess] = useState(false);
  const [prices, setPrices] = useState([
    { size: '35x50', price: 0 },
    { size: '50x70', price: 0 },
    { size: '70x100', price: 0 },
    { size: '100x140', price: 0 },
  ]);

  useEffect(() => {
    fetch(`${config.apiUrl}/api/store`)
      .then((res) => res.json())
      .then((data) => {
        setPhone(data.phone || '');
        setInstagram(data.instagram || '');
        setFacebook(data.facebook || '');
        setTiktok(data.tiktok || '');
        if (data.prices?.length) setPrices(data.prices);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  const handleSave = async () => {
    setSaving(true);
    setSuccess(false);

    try {
      // Guardar datos de texto
      await fetch(`${config.apiUrl}/api/store`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, instagram, facebook, tiktok, prices }),
      });

      setSuccess(true);
      setTimeout(() => setSuccess(false), 3000);
    } catch {} finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center py-12">
        <div className="w-8 h-8 border-4 border-gray-900 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="max-w-2xl space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-800">Tienda</h1>
        <button
          onClick={handleSave}
          disabled={saving}
          className="px-4 py-2 bg-gray-900 text-white rounded-xl font-medium hover:bg-gray-800 disabled:opacity-50 transition-colors"
        >
          {saving ? 'Guardando...' : 'Guardar cambios'}
        </button>
      </div>

      {success && (
        <div className="bg-green-50 border border-green-200 text-green-700 px-4 py-3 rounded-xl">
          ✓ Configuración guardada
        </div>
      )}

      <div className="bg-white rounded-2xl p-5 shadow-sm space-y-4">
        <h2 className="font-semibold text-gray-800">Contacto y redes sociales</h2>

        <div>
          <label className="block text-sm font-medium text-gray-600 mb-1">Teléfono / WhatsApp</label>
          <input
            type="text"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="+57 300 123 4567"
            className="w-full px-3 py-2 border border-gray-200 rounded-xl focus:ring-2 focus:ring-gray-300 outline-none"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-600 mb-1">Instagram</label>
          <input
            type="text"
            value={instagram}
            onChange={(e) => setInstagram(e.target.value)}
            placeholder="@arteka"
            className="w-full px-3 py-2 border border-gray-200 rounded-xl focus:ring-2 focus:ring-gray-300 outline-none"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-600 mb-1">Facebook</label>
          <input
            type="text"
            value={facebook}
            onChange={(e) => setFacebook(e.target.value)}
            placeholder="https://facebook.com/arteka"
            className="w-full px-3 py-2 border border-gray-200 rounded-xl focus:ring-2 focus:ring-gray-300 outline-none"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-600 mb-1">TikTok</label>
          <input
            type="text"
            value={tiktok}
            onChange={(e) => setTiktok(e.target.value)}
            placeholder="@arteka"
            className="w-full px-3 py-2 border border-gray-200 rounded-xl focus:ring-2 focus:ring-gray-300 outline-none"
          />
        </div>
      </div>

      <div className="bg-white rounded-2xl p-5 shadow-sm space-y-4">
        <h2 className="font-semibold text-gray-800">Precios por tamaño</h2>
        <p className="text-sm text-gray-400">Configura el precio de cada tamaño disponible (en tu moneda local)</p>

        <div className="grid grid-cols-2 gap-3">
          {prices.map((item, idx) => (
            <div key={item.size} className="flex items-center gap-2">
              <span className="text-sm font-medium text-gray-600 w-20">{item.size} cm</span>
              <input
                type="number"
                value={item.price || ''}
                onChange={(e) => {
                  const updated = [...prices];
                  updated[idx] = { ...item, price: Number(e.target.value) };
                  setPrices(updated);
                }}
                placeholder="0"
                className="flex-1 px-3 py-2 border border-gray-200 rounded-xl focus:ring-2 focus:ring-gray-300 outline-none"
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
