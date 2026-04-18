import { useState, useEffect } from 'react';
import { supabase } from './lib/supabaseClient';
import { Plus, RefreshCw, AlertTriangle, CheckCircle, Clock, Trash2, Play, Square, Sun, Moon, ChevronDown, ChevronUp } from 'lucide-react';
import './index.css';

function App() {
  const [targets, setTargets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [newUrl, setNewUrl] = useState('');
  const [newProductId, setNewProductId] = useState('');
  const [theme, setTheme] = useState(() => localStorage.getItem('theme') || 'light');
  const [scrapingTargets, setScrapingTargets] = useState(new Set());
  const [refreshingTargets, setRefreshingTargets] = useState(new Set());
  const [expandedRows, setExpandedRows] = useState(new Set());

  useEffect(() => {
    fetchTargets();
    autoRefreshShopify();
  }, []);

  const toggleRow = (id) => {
    setExpandedRows(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleRefreshShopify = async (externalId) => {
    setRefreshingTargets(prev => new Set([...prev, externalId]));
    try {
      const res = await fetch('/api/refresh-shopify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: externalId })
      });
      const data = await res.json();
      if (data.status === 'success') {
        fetchTargets();
      } else {
        console.error('Refresh failed:', data.error);
      }
    } catch (err) {
      console.error('Refresh request error:', err);
    } finally {
      setRefreshingTargets(prev => {
        const next = new Set(prev);
        next.delete(externalId);
        return next;
      });
    }
  };

  const autoRefreshShopify = async () => {
    // Only refresh if there are targets with Shopify IDs
    try {
      await fetch('/api/refresh-all-shopify', { method: 'POST' });
      fetchTargets();
    } catch (err) {
      console.error('Auto-refresh error:', err);
    }
  };

  useEffect(() => {
    // Polling logic: if any target is 'new' or 'syncing', poll more frequently
    const needsPolling = targets.some(t => t.last_sync_status === 'new' || t.last_sync_status === 'syncing');
    
    let interval;
    if (needsPolling) {
      interval = setInterval(() => {
        // Only fetch, don't set loading to true to avoid flickers
        const pollTargets = async () => {
          const { data } = await supabase
            .from('price_tracking')
            .select('*')
            .order('last_checked_at', { ascending: false });
          if (data) {
            setTargets(data);
          }
        };
        pollTargets();
      }, 3000);
    }

    return () => {
      if (interval) clearInterval(interval);
    };
  }, [targets]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('theme', theme);
  }, [theme]);

  const fetchTargets = async () => {
    setLoading(true);
    const { data, error } = await supabase
      .from('price_tracking')
      .select('*')
      .order('last_checked_at', { ascending: false });

    if (error) {
      console.error('Error fetching targets:', error);
    } else {
      setTargets(data || []);
    }
    setLoading(false);
  };


  const extractProductName = (urlStr) => {
    try {
      const url = new URL(urlStr);
      let paths = url.pathname.split('/').filter(Boolean);
      let lastPath = paths[paths.length - 1];
      if (!lastPath) return 'Pending Scrape...';
      return lastPath.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
    } catch {
      return 'Pending Scrape...';
    }
  };

  const handleAddTarget = async (e) => {
    e.preventDefault();
    if (!newUrl) return;

    let finalProductId = newProductId ? newProductId.trim() : '';
    if (finalProductId && !finalProductId.startsWith('gid://')) {
      finalProductId = `gid://shopify/Product/${finalProductId}`;
    }

    const newRow = {
      external_id: newUrl,
      title: extractProductName(newUrl),
      store_name: getStoreName(newUrl),
      current_price: null,
      price_changed: false,
      last_sync_status: 'new',
      shopify_product_id: finalProductId || null,
      manual_stock: false
    };

    const { error } = await supabase.from('price_tracking').insert([newRow]);

    if (error) {
      console.error('Error inserting target:', error);
      alert('Failed to add target: ' + error.message);
    } else {
      fetchTargets();
      setShowModal(false);
      setNewUrl('');
      setNewProductId('');
      
    }
  };

  const handleScrape = async (externalId) => {
    setScrapingTargets(prev => new Set([...prev, externalId]));
    // Optimistically set the row to 'syncing' so the UI updates instantly
    setTargets(prev => prev.map(t => 
      t.external_id === externalId ? { ...t, last_sync_status: 'syncing' } : t
    ));
    try {
      const res = await fetch('/api/scrape-single', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: externalId })
      });
      const data = await res.json();
      if (!data.success) {
        console.error('Scrape failed:', data.error);
      }
    } catch (err) {
      console.error('Scrape request failed:', err);
    } finally {
      setScrapingTargets(prev => {
        const next = new Set(prev);
        next.delete(externalId);
        return next;
      });
      fetchTargets();
    }
  };

  const handleCancelScrape = async (externalId) => {
    try {
      await fetch('/api/scrape-cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: externalId })
      });
    } catch (err) {
      console.error('Cancel request failed:', err);
    } finally {
      setScrapingTargets(prev => {
        const next = new Set(prev);
        next.delete(externalId);
        return next;
      });
      fetchTargets();
    }
  };

  const handleDeleteTarget = async (externalId) => {
    if (!window.confirm('Are you sure you want to stop tracking this target?')) return;
    
    const { error } = await supabase
      .from('price_tracking')
      .delete()
      .eq('external_id', externalId);

    if (error) {
      console.error('Error deleting target:', error);
      alert('Failed to delete target: ' + error.message);
    } else {
      fetchTargets();
    }
  };

  const updateField = async (externalId, field, newValue) => {
    let finalValue = newValue;
    if (field === 'shopify_product_id' && finalValue && !finalValue.startsWith('gid://')) {
      finalValue = `gid://shopify/Product/${finalValue}`;
    }
    if (field === 'shopify_variant_id' && finalValue && !finalValue.startsWith('gid://')) {
      finalValue = `gid://shopify/ProductVariant/${finalValue}`;
    }
  
    const { error } = await supabase
      .from('price_tracking')
      .update({ [field]: finalValue })
      .eq('external_id', externalId);

    if (error) {
      console.error(`Error updating ${field}:`, error);
      alert(`Failed to update ${field}`);
    } else {
      fetchTargets();
    }
  };

  const getStatusBadge = (status, priceChanged) => {
    if (status === 'new') return (
      <div className="sync-status">
        <div className="sync-progress-bar">
          <div className="sync-progress-fill" style={{ width: '20%' }}></div>
        </div>
        <span className="sync-text">Waiting...</span>
      </div>
    );
    if (status === 'syncing') return (
       <div className="sync-status">
        <div className="sync-progress-bar">
          <div className="sync-progress-fill syncing" style={{ width: '60%' }}></div>
        </div>
        <span className="sync-text">Scraping...</span>
      </div>
    );

    if (priceChanged) return <span className="badge badge-warning">Price Changed</span>;
    if (status === 'synced') return <span className="badge badge-success"><CheckCircle size={12} className="inline mr-1" /> Synced</span>;
    if (status === 'mapping_missing' || status === 'mapping_broken') return <span className="badge badge-warning">Action Required</span>;
    return <span className="badge badge-danger"><AlertTriangle size={12} className="inline mr-1" /> Error</span>;
  };

  const getStockBadge = (status) => {
    if (status === 'in_stock') return <span className="badge badge-success">🟢 In Stock</span>;
    if (status === 'out_of_stock') return <span className="badge badge-danger">🔴 Out of Stock</span>;
    return <span className="badge badge-neutral">Unknown</span>;
  };

  const getStoreName = (urlString) => {
    try {
      const url = new URL(urlString);
      let host = url.hostname.replace('www.', '');
      return host.split('.')[0];
    } catch {
      return 'Unknown';
    }
  };

  return (
    <div className="container">
      <header className="header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <img src="/TDW_Logo.png" alt="T-Dot Wheels Logo" style={{ height: '40px' }} />
          <h1>Repricer</h1>
        </div>
        <div className="header-actions">
          <div className="theme-toggle-container">
            <button 
              className={`theme-btn ${theme === 'dark' ? 'active' : ''}`}
              title="Dark Mode (Nox)"
              onClick={() => setTheme('dark')}
            >
              <Moon size={18} />
            </button>
            <button 
              className={`theme-btn ${theme === 'light' ? 'active' : ''}`}
              title="Light Mode (Lumos)"
              onClick={() => setTheme('light')}
            >
              <Sun size={18} />
            </button>
          </div>

          <button className="btn btn-primary refresh-btn" style={{ background: 'transparent', border: '1px solid var(--border-glass)', color: 'var(--accent)' }} onClick={fetchTargets}>
            <RefreshCw size={18} className={loading ? "loader" : ""} /> Refresh
          </button>
          <button className="btn btn-primary add-btn" onClick={() => setShowModal(true)}>
            <Plus size={20} /> <span className="btn-text">Add Target</span>
          </button>
        </div>
      </header>

      <div className="glass-panel table-container">
        {loading && targets.length === 0 ? (
          <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-muted)' }}>
            <div className="loader" style={{ marginBottom: '1rem' }}></div>
            <p>Loading your targets...</p>
          </div>
        ) : targets.length === 0 ? (
          <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-muted)' }}>
            <p>No tracking targets found. Add your first product URL to get started.</p>
          </div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Competitor Store</th>
                <th>Product Name</th>
                <th>Product URL</th>
                <th>Scraped Price</th>
                <th>Target Price (-$1)</th>
                <th>Our Price (Shopify)</th>
                <th>Stock</th>
                <th>Shopify Product ID</th>
                <th>Shopify Variant ID</th>

                <th>Last Check</th>
                <th style={{ textAlign: 'center' }}>Actions</th>
                <th className="mobile-only-header">Details</th>
              </tr>
            </thead>
            <tbody>
              {targets.map((t) => (
                <tr key={t.external_id} className={expandedRows.has(t.external_id) ? 'is-expanded' : ''}>
                  <td data-label="Competitor Store">
                    <input
                      className="edit-input store-input"
                      style={{ fontWeight: '600', textTransform: 'capitalize', color: 'var(--accent)' }}
                      type="text"
                      defaultValue={t.store_name || getStoreName(t.external_id)}
                      onBlur={(e) => {
                        if (e.target.value !== (t.store_name || getStoreName(t.external_id))) {
                          updateField(t.external_id, 'store_name', e.target.value);
                        }
                      }}
                    />
                  </td>
                  <td data-label="Product Name">
                    <input
                      className="edit-input name-input"
                      type="text"
                      defaultValue={t.title || ''}
                      onBlur={(e) => {
                        if (e.target.value !== (t.title || '')) updateField(t.external_id, 'title', e.target.value);
                      }}
                    />
                  </td>
                  <td data-label="Product URL">
                    <input
                      className="edit-input url-input"
                      type="text"
                      defaultValue={t.external_id || ''}
                      onBlur={(e) => {
                        if (e.target.value !== t.external_id) updateField(t.external_id, 'external_id', e.target.value);
                      }}
                    />
                    <a href={t.external_id} target="_blank" rel="noreferrer" className="mobile-only-link" style={{ fontSize: '0.75rem', color: 'var(--accent)', display: 'block', marginTop: '4px' }}>Open Link</a>
                  </td>
                  <td data-label="Scraped Price">
                    <div className="price-input-wrapper">
                      <span className="price-currency">$</span>
                      <input
                        className="edit-input price-input"
                        type="number" step="0.01"
                        defaultValue={t.current_price !== null ? (parseFloat(t.current_price) + 1).toFixed(2) : ''}
                        placeholder="---"
                        onBlur={(e) => {
                          const parsed = parseFloat(e.target.value);
                          if (!isNaN(parsed) && parsed - 1 !== (t.current_price || 0)) updateField(t.external_id, 'current_price', parsed - 1);
                        }}
                      />
                    </div>
                  </td>
                  <td data-label="Target Price (-$1)">
                    <div className="price-input-wrapper">
                      <span className="price-currency success">$</span>
                      <input
                        className="edit-input price-input success"
                        type="number" step="0.01"
                        defaultValue={t.current_price !== null ? parseFloat(t.current_price).toFixed(2) : ''}
                        placeholder="---"
                        onBlur={(e) => {
                          if (parseFloat(e.target.value) !== (t.current_price || 0)) updateField(t.external_id, 'current_price', parseFloat(e.target.value));
                        }}
                      />
                    </div>
                  </td>
                  <td data-label="Our Price (Shopify)" className="shopify-price-cell">
                    {refreshingTargets.has(t.external_id) ? (
                      <RefreshCw size={14} className="loader" />
                    ) : (
                      t.last_synced_price ? `$${parseFloat(t.last_synced_price).toFixed(2)}` : '---'
                    )}
                  </td>
                  <td data-label="Stock">
                    <select 
                      className="edit-input stock-select"
                      value={t.stock_status || 'unknown'}
                      onChange={async (e) => {
                        const newStatus = e.target.value;
                        const { error } = await supabase
                          .from('price_tracking')
                          .update({ stock_status: newStatus, manual_stock: true })
                          .eq('external_id', t.external_id);
                        
                        if (error) {
                          console.error('Error updating stock status:', error);
                        } else {
                          fetchTargets();
                        }
                      }}
                    >
                      <option value="in_stock">🟢 In Stock</option>
                      <option value="out_of_stock">🔴 Out of Stock</option>
                      <option value="unknown">⚪ Unknown</option>
                    </select>
                  </td>
                  <td data-label="Shopify Product ID">
                    <input
                      className="edit-input id-input"
                      type="text" placeholder="e.g. 12345678"
                      defaultValue={t.shopify_product_id ? t.shopify_product_id.replace('gid://shopify/Product/', '') : ''}
                      onBlur={(e) => {
                        const strippedOld = t.shopify_product_id ? t.shopify_product_id.replace('gid://shopify/Product/', '') : '';
                        if (e.target.value !== strippedOld) updateField(t.external_id, 'shopify_product_id', e.target.value);
                      }}
                    />
                  </td>
                  <td data-label="Shopify Variant ID">
                    <input
                      className="edit-input id-input"
                      type="text"
                      placeholder="e.g. 12345678"
                      defaultValue={t.shopify_variant_id ? t.shopify_variant_id.replace('gid://shopify/ProductVariant/', '') : ''}
                      onBlur={(e) => {
                        const strippedOld = t.shopify_variant_id ? t.shopify_variant_id.replace('gid://shopify/ProductVariant/', '') : '';
                        if (e.target.value !== strippedOld) {
                          updateField(t.external_id, 'shopify_variant_id', e.target.value);
                        }
                      }}
                    />
                  </td>

                  <td data-label="Status" className="status-cell">
                    {getStatusBadge(t.last_sync_status, t.price_changed)}
                  </td>
                  <td data-label="Last Check" className="last-check-cell">
                    {t.last_checked_at ? new Date(t.last_checked_at).toLocaleString() : 'Never'}
                  </td>
                  <td data-label="Actions" className="actions-cell">
                    <div style={{ display: 'flex', gap: '6px', justifyContent: 'center' }}>
                      {scrapingTargets.has(t.external_id) || t.last_sync_status === 'syncing' ? (
                        <button 
                          className="btn" 
                          style={{ padding: '0.4rem 0.6rem', background: 'rgba(245, 158, 11, 0.15)', border: '1px solid var(--warning)', color: 'var(--warning)' }}
                          title="Stop Scrape"
                          onClick={() => handleCancelScrape(t.external_id)}
                        >
                          <Square size={14} />
                        </button>
                      ) : (
                        <button 
                          className="btn" 
                          style={{ padding: '0.4rem 0.6rem', background: 'rgba(16, 185, 129, 0.15)', border: '1px solid var(--success)', color: 'var(--success)' }}
                          title="Start Scrape"
                          onClick={() => handleScrape(t.external_id)}
                        >
                          <Play size={14} />
                        </button>
                      )}
                      
                      <button 
                        className="btn" 
                        style={{ padding: '0.4rem 0.6rem', border: '1px solid var(--border-glass)', color: 'var(--accent)' }}
                        title="Refresh Shopify Data"
                        onClick={() => handleRefreshShopify(t.external_id)}
                        disabled={refreshingTargets.has(t.external_id)}
                      >
                        <RefreshCw size={14} className={refreshingTargets.has(t.external_id) ? "loader" : ""} />
                      </button>

                      <button 
                        className="btn btn-danger" 
                        style={{ padding: '0.4rem', border: 'none' }}
                        title="Delete Target"
                        onClick={() => handleDeleteTarget(t.external_id)}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </td>
                  <td className="mobile-toggle-cell">
                    <button 
                      className="btn toggle-btn" 
                      onClick={() => toggleRow(t.external_id)}
                      title={expandedRows.has(t.external_id) ? "Show Less" : "Show More"}
                    >
                      {expandedRows.has(t.external_id) ? <ChevronUp size={20} /> : <ChevronDown size={20} />}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {showModal && (
        <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && setShowModal(false)}>
          <div className="glass-panel modal-content">
            <div className="modal-header">
              <h2>Add URL to Tracker</h2>
            </div>
            <form onSubmit={handleAddTarget}>
              <div style={{ marginBottom: '1rem' }}>
                <label style={{ display: 'block', marginBottom: '0.5rem', color: 'var(--text-muted)' }}>Source Product URL</label>
                <input
                  type="url"
                  className="input"
                  style={{ width: '100%' }}
                  placeholder="https://www.blutronpower.com/products/..."
                  value={newUrl}
                  onChange={(e) => setNewUrl(e.target.value)}
                  required
                />
              </div>
              <div style={{ marginBottom: '1rem' }}>
                <label style={{ display: 'block', marginBottom: '0.5rem', color: 'var(--text-muted)' }}>Target Shopify Product ID</label>
                <input
                  type="text"
                  className="input"
                  style={{ width: '100%' }}
                  placeholder="e.g. 12345678"
                  value={newProductId}
                  onChange={(e) => setNewProductId(e.target.value)}
                />
              </div>
              <div className="modal-actions">
                <button type="button" className="btn btn-danger" onClick={() => setShowModal(false)}>Cancel</button>
                <button type="submit" className="btn btn-primary">Save Target</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
