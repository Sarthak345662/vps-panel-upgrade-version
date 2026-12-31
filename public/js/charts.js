window.Charts = {
  barChart(series, symbol = '₹') {
    const max = Math.max(...series.map((s) => s.value), 100);
    const bars = series.map((s, idx) => {
      const h = Math.max(2, Math.round((s.value / max) * 140));
      const x = 44 + idx * 78;
      const y = 160 - h;
      const fill = s.value > 0 ? '#FF5A1F' : '#ECE8E1';
      return `
        <rect x="${x}" y="${y}" width="54" height="${h}" rx="4" fill="${fill}" />
        <text x="${x + 27}" y="180" text-anchor="middle" fill="#8C867E" font-size="11" font-family="Inter, sans-serif">${s.month}</text>
      `;
    }).join('');
    return `
      <svg viewBox="0 0 530 192" style="width:100%;height:auto;display:block;">
        <line x1="36" y1="20" x2="516" y2="20" stroke="#F0ECE5" stroke-dasharray="3 3" />
        <line x1="36" y1="90" x2="516" y2="90" stroke="#F0ECE5" stroke-dasharray="3 3" />
        <line x1="36" y1="160" x2="516" y2="160" stroke="#E8E4DC" />
        <text x="30" y="24" text-anchor="end" fill="#9B958C" font-size="10">${symbol}${Math.round(max)}</text>
        <text x="30" y="94" text-anchor="end" fill="#9B958C" font-size="10">${symbol}${Math.round(max / 2)}</text>
        <text x="30" y="164" text-anchor="end" fill="#9B958C" font-size="10">${symbol}0</text>
        ${bars}
      </svg>
    `;
  },

  donut(statusCounts) {
    const total = Math.max(
      (statusCounts.running || 0) + (statusCounts.stopped || 0) + (statusCounts.suspended || 0) + (statusCounts.error || 0),
      0
    );
    const r = 46;
    const c = 2 * Math.PI * r;
    const runningPct = total ? (statusCounts.running || 0) / total : 0;
    const stoppedPct = total ? (statusCounts.stopped || 0) / total : 0;
    const suspendedPct = total ? (statusCounts.suspended || 0) / total : 0;
    const dashRun = c * runningPct;
    const dashStop = c * stoppedPct;
    const dashSusp = c * suspendedPct;
    return `
      <div style="display:flex;align-items:center;gap:22px;flex-wrap:wrap;">
        <svg viewBox="0 0 120 120" width="118" height="118" style="flex-shrink:0;">
          <circle cx="60" cy="60" r="${r}" fill="none" stroke="#EFECE6" stroke-width="11" />
          ${dashRun ? `<circle cx="60" cy="60" r="${r}" fill="none" stroke="#10B981" stroke-width="11" stroke-dasharray="${dashRun} ${c}" transform="rotate(-90 60 60)" stroke-linecap="round"/>` : ''}
          ${dashStop ? `<circle cx="60" cy="60" r="${r}" fill="none" stroke="#9CA3AF" stroke-width="11" stroke-dasharray="${dashStop} ${c}" stroke-dashoffset="-${dashRun}" transform="rotate(-90 60 60)"/>` : ''}
          ${dashSusp ? `<circle cx="60" cy="60" r="${r}" fill="none" stroke="#F59E0B" stroke-width="11" stroke-dasharray="${dashSusp} ${c}" stroke-dashoffset="-${dashRun + dashStop}" transform="rotate(-90 60 60)"/>` : ''}
          <text x="60" y="58" text-anchor="middle" font-size="22" font-weight="800" fill="#181715">${total}</text>
          <text x="60" y="73" text-anchor="middle" font-size="9" font-weight="700" fill="#9B958C" letter-spacing="1">RUNNING</text>
        </svg>
        <div style="flex:1;min-width:130px;font-size:12.5px;">
          <div style="display:flex;justify-content:space-between;padding:4px 0;"><span><i style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#10B981;margin-right:7px;"></i>Running</span><b>${statusCounts.running || 0}</b></div>
          <div style="display:flex;justify-content:space-between;padding:4px 0;"><span><i style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#9CA3AF;margin-right:7px;"></i>Stopped</span><b>${statusCounts.stopped || 0}</b></div>
          <div style="display:flex;justify-content:space-between;padding:4px 0;"><span><i style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#F59E0B;margin-right:7px;"></i>Suspended</span><b>${statusCounts.suspended || 0}</b></div>
          <div style="display:flex;justify-content:space-between;padding:4px 0;"><span><i style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#EF4444;margin-right:7px;"></i>Error</span><b>${statusCounts.error || 0}</b></div>
        </div>
      </div>
    `;
  },

  heroWave() {
    return `
      <svg viewBox="0 0 420 96" style="width:100%;height:88px;display:block;">
        <defs>
          <linearGradient id="og" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stop-color="#FF5A1F" stop-opacity="0.45"/>
            <stop offset="100%" stop-color="#FF5A1F" stop-opacity="0.02"/>
          </linearGradient>
        </defs>
        <path d="M0,74 C45,68 70,42 115,48 C160,54 190,26 235,34 C280,42 305,16 345,22 C378,27 398,18 420,14 L420,96 L0,96 Z" fill="url(#og)" />
        <path d="M0,74 C45,68 70,42 115,48 C160,54 190,26 235,34 C280,42 305,16 345,22 C378,27 398,18 420,14" fill="none" stroke="#FF5A1F" stroke-width="2.2" />
      </svg>
    `;
  },

  lineArea(values, color = '#FF5A1F', maxY = 100) {
    const w = 640, h = 110;
    const pts = values.map((v, i) => {
      const x = Math.round((i / Math.max(values.length - 1, 1)) * w);
      const y = Math.round(h - 14 - (Math.min(v, maxY) / maxY) * (h - 26));
      return [x, y];
    });
    const dLine = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0]},${p[1]}`).join(' ');
    const dArea = `${dLine} L${w},${h - 14} L0,${h - 14} Z`;
    const gradId = 'g_' + color.replace('#', '');
    return `
      <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:${h}px;display:block;">
        <defs><linearGradient id="${gradId}" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stop-color="${color}" stop-opacity="0.22"/><stop offset="100%" stop-color="${color}" stop-opacity="0.01"/></linearGradient></defs>
        <line x1="0" y1="${h - 14}" x2="${w}" y2="${h - 14}" stroke="#E8E4DC" />
        <line x1="0" y1="48" x2="${w}" y2="48" stroke="#F1EEE8" stroke-dasharray="3 3" />
        <path d="${dArea}" fill="url(#${gradId})" />
        <path d="${dLine}" fill="none" stroke="${color}" stroke-width="2" />
      </svg>
    `;
  },
};
