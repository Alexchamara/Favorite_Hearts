/**
 * Pricing page (OWNER-DECISIONS sections 2 and 5a): what is free, the plans, and below them the Boost, which is not a
 * plan. Limits and LKR and USD prices come from the live catalogue the owner manages in the app (GET /api/v1/plans), so
 * this page never shows a price members would not pay. While Boosts are not on sale the page does not show one. Plan names and
 * descriptions are the owner's own text, so the cards are built with textContent, never as HTML. They are shown as the
 * owner wrote them; the page's own words come from FH_TEXT (site.js) in the page's language.
 */
(() => {
  'use strict';
  const section = document.querySelector('[data-plans]');
  if (!section) return;
  const carousel = section.querySelector('.pricing-carousel');
  const track = section.querySelector('.pricing-track');
  const dashes = section.querySelector('.pricing-dashes');
  const boostCard = section.querySelector('[data-boost]');
  const status = section.querySelector('#plans-status');
  const toggle = document.querySelector('#currency-toggle');
  const api = ((window.FH_CONFIG && window.FH_CONFIG.apiUrl) || '').replace(/\/$/, '');
  const icons = [
    ['M12 20S3 14.5 3 8.5a4.5 4.5 0 0 1 9-1 4.5 4.5 0 0 1 9 1C21 14.5 12 20 12 20Z'],
    ['m12 2 2.6 6.8L22 12l-7.4 3.2L12 22l-2.6-6.8L2 12l7.4-3.2Z'],
    ['m3 7 5 4 4-7 4 7 5-4-2 12H5Z', 'M6 22h12'],
  ];
  const ROCKET = ['M5 15c-1.5 1.3-2 5-2 5s3.7-.5 5-2c.7-.8.7-2.1-.1-2.9a2.2 2.2 0 0 0-2.9-.1Z', 'm12 15-3-3a22 22 0 0 1 2-4A12.9 12.9 0 0 1 22 2c0 2.7-.8 7.5-6 11a22 22 0 0 1-4 2Z', 'M9 12H4s.6-3 2-4c1.6-1.1 5 0 5 0', 'M12 15v5s3-.6 4-2c1.1-1.6 0-5 0-5'];
  let catalogue = null;

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const amount = (minor) =>
    new Intl.NumberFormat('en-US', { minimumFractionDigits: minor % 100 ? 2 : 0, maximumFractionDigits: 2 }).format(minor / 100);
  const term = (days) => FH_TEXT('web.js.pricing.days', { count: days });
  const limits = (plan) =>
    plan.monthlyRequestCap === null
      ? FH_TEXT('web.js.pricing.daily', { daily: plan.dailyRequestCap })
      : FH_TEXT('web.js.pricing.limits', { daily: plan.dailyRequestCap, monthly: plan.monthlyRequestCap });

  const shortlist = (limit) =>
    limit === null ? FH_TEXT('web.js.pricing.shortlistAll') : FH_TEXT('web.js.pricing.shortlist', { count: limit });
  const boostTerm = (hours) =>
    hours % 24 === 0 ? FH_TEXT('web.js.pricing.days', { count: hours / 24 }) : FH_TEXT('web.js.pricing.hours', { count: hours });

  function icon(paths) {
    const wrap = el('span', 'plan-icon');
    wrap.setAttribute('aria-hidden', 'true');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    for (const d of paths) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    wrap.append(svg);
    return wrap;
  }

  function priceLine(prices, currency) {
    const price = prices.find((p) => p.currency === currency);
    const line = el('p', 'plan-price');
    if (price) line.append(el('span', 'plan-currency', currency), document.createTextNode(' '), el('span', '', amount(price.amountMinor)));
    else line.append(el('span', 'plan-currency', FH_TEXT('web.js.pricing.notOffered', { currency })));
    return line;
  }

  function list(texts) {
    const node = el('ul');
    node.append(...texts.map((text) => el('li', '', text)));
    return node;
  }

  function card({ name, label, tagline, prices, period, features, action, paths }, currency) {
    const article = el('article', 'plan-card');
    article.setAttribute('aria-label', label);
    const top = el('div', 'plan-topline');
    top.append(el('p', 'label', 'Favorite Hearts'), icon(paths));
    article.append(top, el('h3', '', name));
    if (tagline) article.append(el('p', 'plan-tagline', tagline));
    article.append(priceLine(prices, currency), el('p', 'plan-period', period), list(features), el('p', 'plan-selection', action));
    return article;
  }

  /** What a verified member has without paying. */
  const freeCard = ({ freeShortlistLimit }) => ({
    name: FH_TEXT('web.js.pricing.free.name'),
    label: FH_TEXT('web.js.pricing.free.name'),
    prices: ['LKR', 'USD'].map((currency) => ({ currency, amountMinor: 0 })),
    period: FH_TEXT('web.js.pricing.free.term'),
    features: [
      FH_TEXT('web.js.pricing.free.publish'),
      FH_TEXT('web.js.pricing.free.browse'),
      FH_TEXT('web.js.pricing.free.count'),
      shortlist(freeShortlistLimit),
    ],
    action: FH_TEXT('web.js.pricing.free.choose'),
    paths: ['M4 20c0-4 3.6-6 8-6s8 2 8 6', 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z'],
  });

  const planCard = (plan, index) => ({
    name: plan.name,
    label: FH_TEXT('web.js.pricing.planLabel', { name: plan.name }),
    tagline: plan.description,
    prices: plan.prices,
    period: term(plan.termDays),
    features: [
      limits(plan),
      FH_TEXT('web.js.pricing.interested'),
      FH_TEXT('web.js.pricing.accept'),
      FH_TEXT('web.js.pricing.contact'),
      shortlist(plan.shortlistLimit),
      ...(plan.includedBoosts > 0 ? [FH_TEXT('web.js.pricing.boosts', { count: plan.includedBoosts })] : []),
    ],
    action: FH_TEXT('web.js.pricing.choose'),
    paths: icons[index % icons.length],
  });

  /** Below the plans and across the page, so it is not taken for one of them. */
  function renderBoost(boost, currency) {
    boostCard.hidden = !boost;
    if (!boost) return;
    const what = el('div', 'plan-extra-what');
    const head = el('div', 'plan-extra-head');
    head.append(icon(ROCKET), el('h3', '', FH_TEXT('web.js.pricing.boost.name')));
    what.append(head, el('p', 'plan-tagline', FH_TEXT('web.js.pricing.boost.tagline')));
    const cost = el('div', 'plan-extra-cost');
    const price = boost.prices.find((p) => p.currency === currency) || boost.prices[0];
    cost.append(priceLine(boost.prices, currency), el('p', 'plan-period', boostTerm(price.durationHours)), el('p', 'plan-selection', FH_TEXT('web.js.pricing.boost.choose')));
    boostCard.replaceChildren(
      what,
      list([
        FH_TEXT('web.js.pricing.boost.places'),
        FH_TEXT('web.js.pricing.boost.anyone'),
        FH_TEXT('web.js.pricing.boost.noUnlock'),
        FH_TEXT('web.js.pricing.boost.noPromise'),
      ]),
      cost,
    );
  }

  function render() {
    const currency = toggle && toggle.checked ? 'USD' : 'LKR';
    const cards = [freeCard(catalogue), ...catalogue.plans.map(planCard)];
    renderBoost(catalogue.boost, currency);
    track.replaceChildren(...cards.map((item) => card(item, currency)));
    dashes.replaceChildren(
      ...cards.map((item, i) => {
        const button = el('button');
        button.type = 'button';
        button.setAttribute('aria-label', FH_TEXT('web.js.pricing.show', { name: item.name }));
        button.setAttribute('aria-current', String(i === 0));
        const mark = el('span');
        mark.setAttribute('aria-hidden', 'true');
        button.append(mark);
        return button;
      }),
    );
    carousel.dispatchEvent(new CustomEvent('fh:cards'));
  }

  function setMarket() {
    const diaspora = Boolean(toggle && toggle.checked);
    document.querySelector('#currency-local')?.classList.toggle('selected', !diaspora);
    document.querySelector('#currency-overseas')?.classList.toggle('selected', diaspora);
    const description = document.querySelector('#market-description');
    if (description) {
      description.textContent = diaspora
        ? FH_TEXT('web.js.pricing.overseas')
        : FH_TEXT('web.js.pricing.local');
    }
    if (catalogue) render();
  }

  if (toggle) {
    try {
      const saved = JSON.parse(localStorage.getItem('fh-visitor-preferences'));
      toggle.checked = Boolean(saved && saved.country && saved.country !== 'LK');
    } catch (_) {
      // The saved preference is optional.
    }
    toggle.addEventListener('change', setMarket);
    document.addEventListener('fh:preferences', (event) => {
      toggle.checked = event.detail.country !== 'LK';
      setMarket();
    });
  }
  setMarket();

  fetch(`${api}/api/v1/plans`, { headers: { Accept: 'application/json' } })
    .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
    .then((body) => {
      if (!Array.isArray(body.plans) || !body.plans.length) throw new Error('no plans on sale');
      catalogue = body;
      status.hidden = true;
      carousel.hidden = false;
      render();
    })
    .catch(() => {
      status.textContent = FH_TEXT('web.js.pricing.failed');
    });
})();
