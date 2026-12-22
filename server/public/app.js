/* Parent dashboard: connects to the server over WebSocket and shows live data. */
(function () {
  'use strict';

  const KMH_PER_MPH = 1.609344;
  const MIN_LIMIT_MPH = 5;
  const MAX_LIMIT_MPH = 125;
  const MIN_TOLERANCE_MPH = 0;
  const MAX_TOLERANCE_MPH = 15;
  const state = {
    drivers: new Map(),
    alerts: [],
    speedLimitMph: null,
    toleranceMph: null,
    alertLimitMph: null,
    fitted: false,
  };

  function mph(kmh) {
    return Math.round((Number(kmh) || 0) / KMH_PER_MPH);
  }

  const els = {
    conn: document.getElementById('conn'),
    limitForm: document.getElementById('limit-form'),
    limitInput: document.getElementById('limit-input'),
    toleranceInput: document.getElementById('tolerance-input'),
    limitApply: document.getElementById('limit-apply'),
    limitSaved: document.getElementById('limit-saved'),
    drivers: document.getElementById('drivers'),
    alerts: document.getElementById('alerts'),
    empty: document.getElementById('empty'),
    fitAll: document.getElementById('fit-all'),
    familyCode: document.getElementById('family-code'),
    logout: document.getElementById('logout'),
  };

  // ---- Map ---------------------------------------------------------------
  const mapEl = document.getElementById('map');
  let map = null;
  let layers = new Map(); // driverId -> { marker, trail }

  if (window.L) {
    // Start with a wide view of the US. The map zooms in when a driver connects.
    map = L.map(mapEl, { zoomControl: true }).setView([39.8283, -98.5795], 4);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);
    // Keep the map sized correctly when the page layout changes.
    if (window.ResizeObserver) {
      new ResizeObserver(function () {
        if (map) map.invalidateSize();
      }).observe(mapEl);
    }
    setTimeout(function () {
      if (map) map.invalidateSize();
    }, 200);
  } else {
    mapEl.innerHTML =
      '<p style="padding:20px;color:#64748b">Map library could not load (no internet?). Speed and location data still work.</p>';
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function carIcon(driver) {
    const classes = ['car'];
    if (driver.overLimit) classes.push('over');
    if (!driver.online) classes.push('offline');
    const name = escapeHtml(driver.name).slice(0, 14);
    const speed = mph(driver.speedKmh);
    return L.divIcon({
      className: 'car-wrap',
      iconSize: [76, 46],
      iconAnchor: [38, 23],
      html:
        '<div class="' + classes.join(' ') + '">' +
        '<strong>' + speed + '</strong><span>mph</span><em>' + name + '</em>' +
        '</div>',
    });
  }

  function popupHtml(driver) {
    const status = driverStatus(driver);
    const over = driver.online && driver.overLimit;
    const acc = driver.accuracy != null ? ' \u00b7 \u00b1' + Math.round(driver.accuracy) + ' m' : '';
    return (
      '<div class="popup-name">' + escapeHtml(driver.name) + '</div>' +
      '<div class="popup-speed' + (over ? ' over' : '') + '">' +
        mph(driver.speedKmh) + ' mph \u00b7 ' + status.label +
      '</div>' +
      '<div class="popup-meta">Seen ' + timeAgo(driver.lastSeenAt) + acc + '</div>' +
      '<div class="popup-coords">' + driver.lat.toFixed(5) + ', ' + driver.lng.toFixed(5) + '</div>'
    );
  }

  function updateMapDriver(driver) {
    if (!map) return;
    if (!Number.isFinite(driver.lat) || !Number.isFinite(driver.lng)) return;
    let entry = layers.get(driver.id);
    if (!entry) {
      const marker = L.marker([driver.lat, driver.lng], {
        icon: carIcon(driver),
        keyboard: false,
      }).addTo(map);
      marker.bindPopup(popupHtml(driver), { closeButton: true });
      const trail = L.polyline([], { color: '#0284c7', weight: 4, opacity: 0.55 }).addTo(map);
      entry = { marker, trail };
      layers.set(driver.id, entry);
    }

    entry.marker.setLatLng([driver.lat, driver.lng]);
    entry.marker.setIcon(carIcon(driver));
    entry.marker.setPopupContent(popupHtml(driver));
    entry.marker.bindTooltip(
      escapeHtml(driver.name) + ' \u00b7 ' + mph(driver.speedKmh) + ' mph',
      { direction: 'top', offset: [0, -18] },
    );

    const points = (driver.trail || []).map(function (p) { return [p.lat, p.lng]; });
    if (points.length === 0) points.push([driver.lat, driver.lng]);
    entry.trail.setLatLngs(points);

    if (!state.fitted) {
      state.fitted = true;
      const bounds = L.latLngBounds(points);
      map.fitBounds(bounds, { padding: [50, 50], maxZoom: 16 });
    }
  }

  function focusDriver(id) {
    const driver = state.drivers.get(id);
    const entry = layers.get(id);
    if (!map || !driver || !entry) return;
    map.setView([driver.lat, driver.lng], 16, { animate: true });
    entry.marker.openPopup();
    // On a phone the map sits above the cards, so bring it back into view.
    if (mapEl.getBoundingClientRect().bottom < 0 || mapEl.getBoundingClientRect().top > window.innerHeight) {
      mapEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  function fitAllDrivers() {
    if (!map) return;
    const points = [];
    state.drivers.forEach(function (driver) {
      if (Number.isFinite(driver.lat) && Number.isFinite(driver.lng)) {
        points.push([driver.lat, driver.lng]);
      }
    });
    if (points.length === 0) return;
    if (points.length === 1) {
      map.setView(points[0], 16, { animate: true });
    } else {
      map.fitBounds(L.latLngBounds(points), { padding: [60, 60], maxZoom: 16, animate: true });
    }
  }

  function removeMapDriver(id) {
    const entry = layers.get(id);
    if (!entry) return;
    if (map) {
      map.removeLayer(entry.marker);
      map.removeLayer(entry.trail);
    }
    layers.delete(id);
  }

  // ---- Rendering ---------------------------------------------------------
  function timeAgo(ts) {
    const seconds = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (seconds < 2) return 'just now';
    if (seconds < 60) return seconds + 's ago';
    const minutes = Math.round(seconds / 60);
    return minutes + 'm ago';
  }

  function clockTime(ts) {
    const date = new Date(ts);
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function driverStatus(driver) {
    if (driver.online && driver.overLimit) return { label: 'Over limit', cls: 'over' };
    if (driver.online) return { label: 'Driving', cls: 'driving' };
    const silent = Date.now() - driver.lastSeenAt;
    if (driver.ended) return { label: 'Trip ended', cls: 'offline' };
    if (silent > 60000) return { label: 'Offline', cls: 'offline' };
    return { label: 'Paused', cls: 'offline' };
  }

  function renderDrivers() {
    const list = Array.from(state.drivers.values());
    els.empty.classList.toggle('hidden', list.length > 0);
    els.fitAll.classList.toggle('hidden', list.length === 0);

    if (list.length === 0) {
      els.drivers.innerHTML = '<div class="no-alerts">No drivers yet. Open the driver app and start a trip.</div>';
      return;
    }

    els.drivers.innerHTML = list
      .map(function (driver) {
        const status = driverStatus(driver);
        const speed = mph(driver.speedKmh);
        const locateLabel = driver.online ? 'Show on map' : 'Show last location';
        return (
          '<div class="card' + (driver.overLimit ? ' over' : '') + '">' +
            '<div class="card-top">' +
              '<span class="card-name">' + escapeHtml(driver.name) + '</span>' +
              '<span class="badge ' + status.cls + '">' + status.label + '</span>' +
            '</div>' +
            '<div class="card-speed"><strong>' + speed + '</strong><span>mph</span></div>' +
            '<div class="card-meta">' +
              '<span>Limit ' + state.speedLimitMph + ' mph</span>' +
              (state.alertLimitMph != null
                ? '<span>Alerts over ' + state.alertLimitMph + ' mph</span>'
                : '') +
              '<span>Top ' + mph(driver.maxSpeedKmh) + ' mph</span>' +
              '<span>Seen ' + timeAgo(driver.lastSeenAt) + '</span>' +
              (driver.accuracy != null ? '<span>\u00b1' + Math.round(driver.accuracy) + ' m</span>' : '') +
            '</div>' +
            '<button class="card-locate" type="button" data-locate="' + escapeHtml(driver.id) + '">' +
              locateLabel +
            '</button>' +
          '</div>'
        );
      })
      .join('');
  }

  function renderAlerts() {
    if (state.alerts.length === 0) {
      els.alerts.innerHTML = '<li class="no-alerts" style="border-left:1px dashed #e2e8f0">No alerts yet.</li>';
      return;
    }
    els.alerts.innerHTML = state.alerts
      .slice(0, 30)
      .map(function (alert) {
        const level = alert.level === 'danger' ? 'danger' : 'info';
        return (
          '<li class="' + level + '">' +
            '<span>' + escapeHtml(alert.message) + '</span>' +
            '<time>' + clockTime(alert.ts) + '</time>' +
          '</li>'
        );
      })
      .join('');
  }

  function applyLimit(msg) {
    state.speedLimitMph = msg.speedLimitMph != null ? msg.speedLimitMph : mph(msg.speedLimitKmh);
    state.toleranceMph = msg.toleranceMph != null ? msg.toleranceMph : 0;
    state.alertLimitMph =
      msg.alertLimitMph != null
        ? msg.alertLimitMph
        : state.speedLimitMph + state.toleranceMph;
  }

  function renderLimit() {
    if (state.speedLimitMph == null) return;
    if (els.limitInput.disabled) {
      els.limitInput.disabled = false;
      if (els.toleranceInput) els.toleranceInput.disabled = false;
      if (els.limitApply) els.limitApply.disabled = false;
    }
    if (document.activeElement !== els.limitInput) {
      els.limitInput.value = String(state.speedLimitMph);
    }
    if (els.toleranceInput && document.activeElement !== els.toleranceInput) {
      els.toleranceInput.value = String(state.toleranceMph);
    }
  }

  function renderAll() {
    renderLimit();
    renderDrivers();
    renderAlerts();
  }

  // ---- WebSocket ---------------------------------------------------------
  let socket = null;
  let reconnectTimer = null;
  let loggedOut = false;

  function setConnection(status, text) {
    els.conn.textContent = text;
    els.conn.className = 'pill ' + status;
  }

  function connect() {
    clearTimeout(reconnectTimer);
    const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    setConnection('', 'Connecting...');
    socket = new WebSocket(proto + location.host + '/ws');

    socket.onopen = function () {
      setConnection('live', 'Live');
    };

    socket.onmessage = function (event) {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (err) {
        return;
      }
      handleMessage(msg);
    };

    socket.onclose = function (event) {
      if (loggedOut) return;
      if (event && event.code === 4401) {
        location.href = '/login';
        return;
      }
      if (event && event.code === 4402) {
        location.href = '/subscribe';
        return;
      }
      setConnection('down', 'Reconnecting...');
      reconnectTimer = setTimeout(connect, 2000);
    };

    socket.onerror = function () {
      if (socket) socket.close();
    };
  }

  function handleMessage(msg) {
    if (msg.type === 'snapshot') {
      applyLimit(msg);
      state.alerts = Array.isArray(msg.alerts) ? msg.alerts : [];
      if (msg.familyCode && els.familyCode) {
        els.familyCode.textContent = msg.familyCode;
      }

      const incoming = new Map();
      (msg.drivers || []).forEach(function (driver) {
        incoming.set(driver.id, driver);
        updateMapDriver(driver);
      });
      state.drivers.forEach(function (_driver, id) {
        if (!incoming.has(id)) removeMapDriver(id);
      });
      state.drivers = incoming;
      renderAll();
      return;
    }

    if (msg.type === 'driver') {
      state.drivers.set(msg.driver.id, msg.driver);
      updateMapDriver(msg.driver);
      renderDrivers();
      return;
    }

    if (msg.type === 'alert') {
      state.alerts.unshift(msg.alert);
      if (state.alerts.length > 50) state.alerts.length = 50;
      renderAlerts();
      return;
    }

    if (msg.type === 'limit') {
      applyLimit(msg);
      renderLimit();
      renderDrivers();
      if (pendingLimitSave) {
        pendingLimitSave = false;
        showLimitSaved();
      }
      return;
    }

    if (msg.type === 'error') {
      pendingLimitSave = false;
      if (els.limitSaved) els.limitSaved.textContent = '';
      if (state.speedLimitMph != null) {
        els.limitInput.value = String(state.speedLimitMph);
        if (els.toleranceInput) els.toleranceInput.value = String(state.toleranceMph);
      }
      const target =
        els.toleranceInput && String(msg.message || '').indexOf('Allowance') === 0
          ? els.toleranceInput
          : els.limitInput;
      target.setCustomValidity(msg.message);
      target.reportValidity();
    }
  }

  let pendingLimitSave = false;
  let limitSavedTimer = null;

  function showLimitSaved() {
    if (!els.limitSaved) return;
    els.limitSaved.textContent =
      'Saved: ' + state.speedLimitMph + ' mph' +
      (state.toleranceMph ? ' + ' + state.toleranceMph + ' over' : '');
    clearTimeout(limitSavedTimer);
    limitSavedTimer = setTimeout(function () {
      els.limitSaved.textContent = '';
    }, 4000);
  }

  els.limitForm.addEventListener('submit', function (event) {
    event.preventDefault();
    els.limitInput.setCustomValidity('');
    if (els.toleranceInput) els.toleranceInput.setCustomValidity('');
    const limit = Number(els.limitInput.value);
    if (!Number.isFinite(limit) || limit < MIN_LIMIT_MPH || limit > MAX_LIMIT_MPH) {
      els.limitInput.setCustomValidity(
        'Use a value between ' + MIN_LIMIT_MPH + ' and ' + MAX_LIMIT_MPH + ' mph.',
      );
      els.limitInput.reportValidity();
      return;
    }
    const tolerance = els.toleranceInput ? Number(els.toleranceInput.value) : state.toleranceMph;
    if (
      els.toleranceInput &&
      (!Number.isFinite(tolerance) || tolerance < MIN_TOLERANCE_MPH || tolerance > MAX_TOLERANCE_MPH)
    ) {
      els.toleranceInput.setCustomValidity(
        'Use a value between ' + MIN_TOLERANCE_MPH + ' and ' + MAX_TOLERANCE_MPH + ' mph over.',
      );
      els.toleranceInput.reportValidity();
      return;
    }
    if (socket && socket.readyState === WebSocket.OPEN) {
      pendingLimitSave = true;
      if (els.limitSaved) els.limitSaved.textContent = 'Saving...';
      socket.send(
        JSON.stringify({
          type: 'setLimit',
          speedLimitMph: Math.round(limit),
          toleranceMph: Math.round(tolerance || 0),
        }),
      );
    } else {
      els.limitInput.setCustomValidity('Not connected to the server yet.');
      els.limitInput.reportValidity();
    }
  });

  els.limitInput.addEventListener('input', function () {
    els.limitInput.setCustomValidity('');
  });

  if (els.toleranceInput) {
    els.toleranceInput.addEventListener('input', function () {
      els.toleranceInput.setCustomValidity('');
    });
  }

  els.drivers.addEventListener('click', function (event) {
    const button = event.target.closest('[data-locate]');
    if (!button) return;
    focusDriver(button.getAttribute('data-locate'));
  });

  els.fitAll.addEventListener('click', fitAllDrivers);

  if (els.logout) {
    els.logout.addEventListener('click', function () {
      loggedOut = true;
      clearTimeout(reconnectTimer);
      if (socket) socket.close();
      fetch('/api/auth/web-logout', { method: 'POST' }).finally(function () {
        location.href = '/login';
      });
    });
  }

  // Update "seen Xs ago", card buttons and any open popup every second.
  setInterval(function () {
    renderDrivers();
    layers.forEach(function (entry, id) {
      const driver = state.drivers.get(id);
      if (driver && entry.marker.isPopupOpen()) {
        entry.marker.setPopupContent(popupHtml(driver));
      }
    });
  }, 1000);

  renderAll();
  connect();
})();
