(() => {
  if (globalThis.__jafJobScraper) return;

  const TRACKING_PARAMS = /^(utm_|gclid$|fbclid$|source$|src$|ref$)/i;
  const JOB_LINK_RE = /\/(?:job|jobs)(?:\/view)?\/[^/?#]+|\/careers?\/.*\/job\//i;

  function cleanText(value, max = 20000) {
    return String(value || '')
      .replace(/\u00a0/g, ' ')
      .replace(/\r/g, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, max);
  }

  function stripHtml(value, max = 20000) {
    if (!value) return '';
    const box = document.createElement('div');
    box.innerHTML = String(value);
    box.querySelectorAll('script,style,noscript,svg,iframe,form').forEach(node => node.remove());
    return cleanText(box.innerText || box.textContent || '', max);
  }

  function isVisible(element) {
    if (!element) return false;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 1 && rect.height > 1;
  }

  function firstElement(selectors, root = document) {
    for (const selector of selectors) {
      const element = root.querySelector(selector);
      if (element) return element;
    }
    return null;
  }

  function firstText(selectors, root = document, max = 1000) {
    const element = firstElement(selectors, root);
    return cleanText(element?.innerText || element?.textContent || '', max);
  }

  function canonicalUrl(value) {
    if (!String(value || '').trim()) return '';
    try {
      const url = new URL(value, location.href);
      if (!/^https?:$/.test(url.protocol)) return '';
      url.hash = '';
      for (const key of [...url.searchParams.keys()]) {
        if (TRACKING_PARAMS.test(key)) url.searchParams.delete(key);
      }
      url.pathname = url.pathname.replace(/\/{2,}/g, '/').replace(/\/$/, '') || '/';
      return url.href;
    } catch (_) {
      return '';
    }
  }

  function identifierValue(identifier) {
    if (typeof identifier === 'string') return cleanText(identifier, 200);
    if (!identifier || typeof identifier !== 'object') return '';
    return cleanText(identifier.value || identifier.name || '', 200);
  }

  function requisitionFromUrl(url) {
    try {
      const parsed = new URL(url);
      for (const key of ['jobId', 'jobid', 'job_id', 'gh_jid', 'lever-origin']) {
        if (parsed.searchParams.get(key)) return cleanText(parsed.searchParams.get(key), 200);
      }
      const parts = parsed.pathname.split('/').filter(Boolean);
      const jobIndex = parts.findIndex(part => /^jobs?$/i.test(part));
      if (jobIndex >= 0 && parts[jobIndex + 1] && !/^view$/i.test(parts[jobIndex + 1])) {
        return cleanText(parts[jobIndex + 1], 200);
      }
      if (jobIndex >= 0 && /^view$/i.test(parts[jobIndex + 1] || '') && parts[jobIndex + 2]) {
        return cleanText(parts[jobIndex + 2], 200);
      }
    } catch (_) {}
    return '';
  }

  function locationFromJsonLd(job) {
    if (/TELECOMMUTE/i.test(String(job.jobLocationType || ''))) return 'Remote';
    const locations = Array.isArray(job.jobLocation) ? job.jobLocation : [job.jobLocation];
    const values = [];
    for (const entry of locations.filter(Boolean)) {
      const address = entry.address || entry;
      const text = [address.addressLocality, address.addressRegion, address.addressCountry]
        .filter(Boolean).join(', ');
      if (text) values.push(text);
    }
    return [...new Set(values)].join(' / ');
  }

  function jsonLdJobObjects() {
    const found = [];
    const seen = new WeakSet();
    const visit = value => {
      if (!value) return;
      if (Array.isArray(value)) { value.forEach(visit); return; }
      if (typeof value !== 'object') return;
      if (seen.has(value)) return;
      seen.add(value);
      const types = Array.isArray(value['@type']) ? value['@type'] : [value['@type']];
      if (types.some(type => String(type).toLowerCase() === 'jobposting')) found.push(value);
      Object.entries(value).forEach(([key, nested]) => {
        if (key !== '@context' && key !== 'description') visit(nested);
      });
    };
    document.querySelectorAll('script[type="application/ld+json"]').forEach(script => {
      try { visit(JSON.parse(script.textContent || '')); } catch (_) {}
    });
    return found;
  }

  function jobFromJsonLd(job, source) {
    const url = canonicalUrl(job.url || location.href);
    return {
      title: cleanText(job.title || job.name || '', 500),
      company: cleanText(job.hiringOrganization?.name || '', 500),
      location: locationFromJsonLd(job),
      url,
      requisitionId: identifierValue(job.identifier) || requisitionFromUrl(url),
      postedDate: cleanText(job.datePosted || job.datePublished || '', 100),
      description: stripHtml(job.description || '', 20000),
      descriptionSource: source
    };
  }

  function detectPlatform() {
    const host = location.hostname.toLowerCase();
    const scripts = [...document.scripts].map(script => script.src || '').join(' ').toLowerCase();
    if (host.includes('greenhouse.io') || document.querySelector('#grnhse_app')) return 'greenhouse';
    if (host.includes('lever.co') || document.querySelector('.lever')) return 'lever';
    if (host.includes('ashbyhq.com')) return 'ashby';
    if (host.includes('myworkdayjobs.com') || document.querySelector('[data-automation-id]')) return 'workday';
    if (scripts.includes('phenompeople') || document.querySelector('[data-ph-at-id]')) return 'phenom';
    if (host.includes('icims.com') || document.querySelector('.iCIMS_JobContent')) return 'icims';
    return 'generic';
  }

  function cardSelectors(platform) {
    const selectors = {
      phenom: ['[data-ph-at-id="jobs-list"] [data-ph-at-id="jobs-list-item"]', '[data-ph-at-id="jobs-list-item"]'],
      greenhouse: ['.opening', '.job-post', '[class*="job-post"]'],
      lever: ['.posting', '.posting-btn-submit'],
      ashby: ['[class*="jobPosting"]', '[class*="job-card"]'],
      workday: ['[data-automation-id="jobTitle"]', 'li[role="listitem"]'],
      icims: ['.iCIMS_JobsTable .row', '.iCIMS_JobHeaderGroup']
    };
    // Hashed CSS-module class names ("card-F1ebU") defeat class matching, so
    // also match the id and data-attribute conventions those sites keep stable.
    return selectors[platform] || [
      '[class*="job-card" i]', '[class*="jobcard" i]', '[class*="job-list-item" i]',
      '[class*="job-tile" i]', '[class*="job-result" i]',
      '[id^="job-card" i]', '[id*="job-card-" i]', '[id*="job-list-item" i]',
      '[data-testid*="job-card" i]', '[data-test-id*="job-card" i]',
      '[data-testid*="job-list" i]', '[data-test-id*="job-list" i]',
      'article[class*="job" i]', 'li[class*="job" i]', '.opening', '.posting'
    ];
  }

  // Client-side frameworks ship the row template in the served markup and clone
  // it once per record after their data XHR resolves. Until then the template
  // itself matches every card selector, so an early inspection counts it as a
  // posting — a Phenom/Aurelia listing served with
  // `<li data-ph-at-id="jobs-list-item" repeat.for="eachJob of jobResults">`
  // reads as exactly one job. Reject these explicitly.
  const TEMPLATE_ATTRS = ['repeat.for', 'v-for', 'ng-repeat', '*ngfor', 'data-bind', 'x-for', 'each'];
  function isFrameworkTemplate(element) {
    if (!element || typeof element.getAttributeNames !== 'function') return false;
    const names = element.getAttributeNames().map(name => name.toLowerCase());
    if (TEMPLATE_ATTRS.some(attr => names.includes(attr))) return true;
    if (element.closest && element.closest('template')) return true;
    // Unevaluated interpolation left in the markup: ${job.title}, {{ job.title }}
    return /\$\{[^}]{1,60}\}|\{\{[^}]{1,60}\}\}/.test(element.textContent || '');
  }

  function closestUsefulCard(anchor) {
    let node = anchor;
    for (let depth = 0; depth < 7 && node?.parentElement; depth++) {
      node = node.parentElement;
      const text = cleanText(node.innerText || '', 5000);
      const linkCount = node.querySelectorAll('a[href]').length;
      if (text.length >= 40 && text.length <= 5000 && linkCount <= 12) return node;
    }
    return anchor.parentElement || anchor;
  }

  function cardToJob(card, platform) {
    if (isFrameworkTemplate(card)) return null;
    let anchor;
    if (platform === 'phenom') anchor = card.querySelector('[data-ph-at-id="job-link"]');
    if (!anchor && platform === 'lever') anchor = card.matches('a[href]') ? card : card.querySelector('a.posting-title, a[href]');
    if (!anchor && platform === 'workday') anchor = card.closest('a[href]') || card.querySelector('a[href]');
    if (!anchor) {
      // Many listings make the whole card a single <a>, so the card element
      // itself has to be a candidate — not just its descendants.
      const candidates = card.matches?.('a[href]')
        ? [card, ...card.querySelectorAll('a[href]')]
        : [...card.querySelectorAll('a[href]')];
      anchor = candidates.find(link => JOB_LINK_RE.test(link.pathname || link.href)) || candidates[0];
    }
    const url = canonicalUrl(anchor?.href || '');
    if (!url || /\/(?:apply|application)(?:\/|$)/i.test(new URL(url).pathname)) return null;

    // When the card is one big anchor, anchor.innerText is the entire card
    // (title, location, department, posted date). Prefer the structured title
    // element in that case, and keep the anchor's text for plain link lists.
    const structuredTitle = firstText([
      '[data-ph-at-id="job-title"]', '[data-automation-id="jobTitle"]',
      'h1', 'h2', 'h3', '[class*="title" i]', '[class*="Title"]'
    ], card, 500);
    const anchorTitle = cleanText(
      anchor?.getAttribute('data-job-title') || anchor?.getAttribute('aria-label') || anchor?.innerText || '',
      500
    );
    const anchorTitleIsCard = Boolean(anchorTitle) &&
      (anchorTitle.includes('\n') || anchorTitle.length > 120);
    const title = (structuredTitle && (!anchorTitle || anchorTitleIsCard))
      ? structuredTitle
      : (anchorTitle || structuredTitle);
    if (!title) return null;

    const company = firstText([
      '[data-ph-at-id="company-name"]', '[data-automation-id="company"]',
      '[class*="company" i]', '.posting-categories .sort-by-team'
    ], card, 500);
    const jobLocation = firstText([
      '[data-ph-at-id="job-info"]', '[data-ph-at-id="location"]',
      '[data-automation-id="locations"]', '[class*="location" i]',
      '.posting-categories .sort-by-location'
    ], card, 500);
    const description = firstText([
      '[data-ph-at-id="jobdescription-text"]', '[class*="description" i]', 'p'
    ], card, 20000);

    return {
      title,
      company,
      location: jobLocation,
      url,
      requisitionId: requisitionFromUrl(url),
      postedDate: firstText(['time', '[data-automation-id="postedOn"]', '[class*="date" i]'], card, 100),
      description,
      descriptionSource: description ? 'listing' : ''
    };
  }

  function collectListingJobs(platform) {
    const pageUrl = canonicalUrl(location.href);
    const jsonLdJobs = jsonLdJobObjects().map(job => jobFromJsonLd(job, 'jsonld_listing'));
    const cardJobs = [];
    const seenCards = new Set();
    let cardsFound = 0;
    for (const selector of cardSelectors(platform)) {
      document.querySelectorAll(selector).forEach(element => {
        const card = platform === 'workday' && element.matches('[data-automation-id="jobTitle"]')
          ? closestUsefulCard(element) : element;
        if (seenCards.has(card)) return;
        seenCards.add(card);
        const job = cardToJob(card, platform);
        if (job) { cardJobs.push(job); cardsFound++; }
      });
    }

    // A split-pane listing renders the open posting into a detail panel, which
    // publishes exactly one JSON-LD JobPosting for that one job. Gating the
    // anchor sweep on `jobs.length` let that single entry stand in for the
    // whole page, so gate it on what card discovery actually found instead.
    if (!cardsFound) {
      document.querySelectorAll('a[href]').forEach(anchor => {
        if (!JOB_LINK_RE.test(anchor.pathname || anchor.href)) return;
        const job = cardToJob(closestUsefulCard(anchor), platform) || cardToJob(anchor, platform);
        if (job) cardJobs.push(job);
      });
    }

    // That same detail-panel entry describes the listing page itself rather
    // than its own posting, so it carries the page URL and no requisition id
    // and survives de-duplication as a phantom extra copy of whichever card is
    // open. Once real cards exist, drop the self-referential entry; on an
    // actual detail page there are no cards and it is the only real result.
    // JSON-LD still comes first, so its descriptions keep their precedence.
    const jobs = [
      ...jsonLdJobs.filter(job => !cardJobs.length || job.url !== pageUrl),
      ...cardJobs
    ];

    const unique = [];
    const seen = new Set();
    for (const job of jobs) {
      const key = job.requisitionId ? `id:${job.requisitionId.toLowerCase()}` : `url:${job.url}`;
      if (!job.url || seen.has(key)) continue;
      seen.add(key);
      unique.push(job);
    }
    return unique;
  }

  function findTotal() {
    const text = firstText([
      '[data-ph-at-id="search-page-top-job-count"]', '[data-ph-at-id="pagination-info"]',
      '[data-automation-id="searchResultsCount"]', '[class*="result-count" i]',
      '[class*="job-count" i]', '[aria-live="polite"]'
    ], document, 500);
    const match = text.match(/([\d,]+)\s+(?:jobs?|results?|openings?)/i)
      || text.match(/(?:jobs?|results?|openings?)\s*[:(-]?\s*([\d,]+)/i);
    if (match) {
      const scoped = Number(match[1].replace(/,/g, ''));
      if (Number.isFinite(scoped) && scoped > 0) return scoped;
    }

    // Nothing above reaches a count rendered as a bare text node with no class,
    // id or aria hook — which is how several React career sites emit it. Sweep
    // visible leaf nodes for a short "139 jobs" / "of 139 results" label.
    const leaves = [...document.querySelectorAll('span,div,p,h1,h2,h3,strong,b,li')].slice(0, 6000);
    for (const element of leaves) {
      if (element.children.length || !isVisible(element)) continue;
      const label = cleanText(element.textContent, 80);
      if (!label || label.length > 40) continue;
      const hit = label.match(/(?:^|\bof\s+)([\d,]+)\+?\s+(?:jobs?|results?|openings?|positions?)\b/i);
      if (!hit) continue;
      const total = Number(hit[1].replace(/,/g, ''));
      if (Number.isFinite(total) && total > 0) return total;
    }
    return null;
  }

  // Flags a listing page that yielded almost nothing while still looking like a
  // list, so an extraction failure surfaces to the user instead of passing as a
  // complete one-posting result.
  function listingSuspicion(jobs, reportedTotal) {
    // Two independent ways a listing page can be under-read. The first is a
    // page that plainly looks like a list but yielded almost nothing. The
    // second is stronger and needs no DOM heuristics at all: the site states
    // how many results it has, and we extracted fewer than any real first page
    // would hold. That second check is what catches this class of failure on a
    // site nobody has looked at yet — an under-read is measured against the
    // site's own number rather than guessed at.
    const total = Number(reportedTotal);
    const undercount = Number.isFinite(total) && total > 0 && jobs.length < Math.min(total, 3);
    if (jobs.length > 1 && !undercount) return null;
    const jobLinks = new Set(
      [...document.querySelectorAll('a[href]')]
        .filter(anchor => isVisible(anchor) && JOB_LINK_RE.test(anchor.pathname || anchor.href))
        .map(anchor => canonicalUrl(anchor.href))
        .filter(Boolean)
    ).size;

    // Count the largest run of same-shaped siblings: a rendered list of cards.
    const shapes = new Map();
    const candidates = [...document.querySelectorAll('a[href],article,li,div[class],div[id]')].slice(0, 6000);
    for (const element of candidates) {
      const parent = element.parentElement;
      if (!parent) continue;
      const className = typeof element.className === 'string' ? element.className.trim() : '';
      const idShape = (element.id || '').replace(/\d+/g, '#');
      if (!className && !idShape) continue;
      const key = `${element.tagName}|${className}|${idShape}`;
      let byParent = shapes.get(key);
      if (!byParent) { byParent = new Map(); shapes.set(key, byParent); }
      byParent.set(parent, (byParent.get(parent) || 0) + 1);
    }
    let similarSiblings = 0;
    for (const byParent of shapes.values()) {
      for (const count of byParent.values()) {
        if (count > similarSiblings) similarSiblings = count;
      }
    }

    if (!undercount && similarSiblings < 3 && jobLinks < 3) return null;
    const evidence = undercount
      ? `the site reports ${total} result${total === 1 ? '' : 's'} on this page`
      : `this page contains ${jobLinks} distinct job link${jobLinks === 1 ? '' : 's'} `
        + `and a run of ${similarSiblings} repeated card-shaped elements`;
    return {
      reason: undercount ? 'reported_total_mismatch' : 'low_yield_listing',
      found: jobs.length,
      reportedTotal: Number.isFinite(total) ? total : null,
      similarSiblings,
      jobLinks,
      message: `Listing detection may have failed: only ${jobs.length} posting${jobs.length === 1 ? '' : 's'} `
        + `could be extracted, but ${evidence}. Scanning now would under-report this site.`
    };
  }

  function findPaginationControl(kind) {
    const selectors = kind === 'next'
      ? ['a[rel="next"]', '[data-ph-at-id="pagination-next-link"]', 'nav [aria-label*="next page" i]',
         '[role="navigation"] [aria-label*="next page" i]', 'button[data-automation-id*="next" i]',
         // Icon-only pagination buttons carry the only clue in aria-label, and
         // it is rarely the exact words "next page" ("Next jobs", "Next results").
         '[class*="pagination" i] [aria-label*="next" i]', '[class*="pager" i] [aria-label*="next" i]',
         'a[aria-label*="next" i]', 'button[aria-label*="next" i]',
         '[class*="pagination-next" i]', '[class*="paginationNext" i]']
      : ['[data-ph-at-id="pagination-page-number-link"]', '[aria-label="Page 1" i]'];
    for (const selector of selectors) {
      for (const element of document.querySelectorAll(selector)) {
        if (!isVisible(element) || element.matches('[disabled], [aria-disabled="true"]')) continue;
        // CSS-module buttons express the disabled state only as a hashed class
        // ("button-module_disabled__c0pm5") while aria-disabled stays "false".
        if (/(?:^|[\s_-])disabled(?:[\s_-]|$)/i.test(
          typeof element.className === 'string' ? element.className : ''
        )) continue;
        if (kind === 'first' && cleanText(element.textContent, 20) !== '1' && !/page 1/i.test(element.getAttribute('aria-label') || '')) continue;
        return element;
      }
    }
    if (kind === 'next') {
      return [...document.querySelectorAll('a,button')].find(element =>
        isVisible(element) && /^(next|next page|show more jobs|more jobs)$/i.test(cleanText(element.textContent, 80))
      ) || null;
    }
    return null;
  }

  function findNextNumberedPageUrl() {
    const links = [...document.querySelectorAll(
      '[data-ph-at-id="pagination-page-number-link"], a[aria-label^="Page " i]'
    )].filter(isVisible).map(element => {
      const ariaLabel = element.getAttribute('aria-label') || '';
      const numberText = element.getAttribute('data-ph-at-text') || cleanText(element.textContent, 20);
      const pageNumber = Number(ariaLabel.match(/page\s+(\d+)/i)?.[1] || numberText);
      const url = canonicalUrl(element.getAttribute('href') || '');
      const current = element.getAttribute('aria-current') === 'true'
        || Boolean(element.closest?.('[aria-current="true"], .active'))
        || url === canonicalUrl(location.href);
      return { pageNumber, url, current };
    }).filter(page => Number.isInteger(page.pageNumber) && page.pageNumber > 0 && page.url);

    const current = links.find(page => page.current);
    if (!current) return '';
    return links
      .filter(page => page.pageNumber > current.pageNumber)
      .sort((left, right) => left.pageNumber - right.pageNumber)[0]?.url || '';
  }

  function visibleFilters() {
    const filters = [];
    const url = new URL(location.href);
    for (const [key, value] of url.searchParams) {
      if (!TRACKING_PARAMS.test(key) && value) filters.push(`${key}=${value}`);
    }
    document.querySelectorAll('select, input[type="search"], input[aria-label*="search" i], input:checked').forEach(element => {
      if (!isVisible(element)) return;
      const value = cleanText(element.value || element.getAttribute('aria-label') || '', 100);
      if (!value) return;
      const label = cleanText(element.labels?.[0]?.innerText || element.name || element.id || 'filter', 100);
      filters.push(`${label}: ${value}`);
    });
    return [...new Set(filters)].slice(0, 20);
  }

  function detectBlocked(jobsFound = 0) {
    const body = cleanText(document.body?.innerText || '', 6000).toLowerCase();
    const title = document.title.toLowerCase();
    const visibleCaptcha = [...document.querySelectorAll(
      'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], .g-recaptcha, .h-captcha, [class*="turnstile" i]'
    )].some(isVisible);
    if ((visibleCaptcha && /verify (?:that )?you are human|complete (?:the )?captcha|security challenge|i'?m not a robot/.test(body)) ||
        /captcha challenge|verify you are human/.test(`${title} ${body.slice(0, 2500)}`)) {
      return { reason: 'captcha', message: 'A CAPTCHA or human-verification challenge is blocking the page.' };
    }
    if (jobsFound > 0) return null;
    if (/cf-chl-|challenge-platform/.test(document.documentElement.innerHTML.slice(0, 10000)) ||
        /access denied|unusual traffic|automated requests|temporarily blocked/.test(`${title} ${body.slice(0, 2500)}`)) {
      return { reason: 'bot_detection', message: 'The site is blocking automated access.' };
    }
    if (/too many requests|rate limit|error 429/.test(`${title} ${body.slice(0, 2500)}`)) {
      return { reason: 'rate_limited', message: 'The site is rate limiting requests.' };
    }
    if (/sign in to continue|login required|please log in|authentication required/.test(`${title} ${body.slice(0, 2500)}`)) {
      return { reason: 'login_required', message: 'The site requires a manual sign-in.' };
    }
    return null;
  }

  function inspectListing() {
    const platform = detectPlatform();
    const jobs = collectListingJobs(platform);
    const reportedTotal = findTotal();
    const next = findPaginationControl('next');
    const first = findPaginationControl('first');
    const directNextUrl = canonicalUrl(next?.getAttribute('href') || '');
    const nextUrl = directNextUrl || findNextNumberedPageUrl();
    const firstPageUrl = canonicalUrl(first?.getAttribute('href') || '');
    return {
      mode: 'listing',
      url: canonicalUrl(location.href),
      title: document.title,
      platform,
      jobs,
      reportedTotal,
      filters: visibleFilters(),
      nextUrl,
      nextControl: Boolean(next && !directNextUrl && !nextUrl),
      firstPageUrl,
      firstPageControl: Boolean(first && !firstPageUrl),
      blocked: detectBlocked(jobs.length),
      listingSuspect: listingSuspicion(jobs, reportedTotal)
    };
  }

  function detailDescription(platform) {
    const selectors = [
      '[data-ph-at-id="jobdescription-text"]',
      '[data-automation-id="jobPostingDescription"]',
      '#content .job-post-content', '#content',
      '.section-wrapper', '.posting-page .content',
      '.iCIMS_JobContent', '.jobDescriptionText', '#jobDescriptionText',
      '[class*="job-description" i]', '[class*="jobDescription" i]',
      'main article', 'article'
    ];
    if (platform === 'phenom') selectors.unshift('.job-description');
    let best = '';
    for (const selector of selectors) {
      document.querySelectorAll(selector).forEach(element => {
        const text = cleanText(element.innerText || element.textContent || '', 20000);
        if (text.length > best.length) best = text;
      });
      if (best.length >= 300 && !/^(main|article)$/.test(selector)) break;
    }
    return best;
  }

  function inspectDetail() {
    const platform = detectPlatform();
    const ldJobs = jsonLdJobObjects().map(job => jobFromJsonLd(job, 'jsonld_detail'));
    const ldJob = ldJobs.sort((a, b) => b.description.length - a.description.length)[0] || null;
    const body = cleanText(document.body?.innerText || '', 7000);
    const expired = /job (?:is )?no longer available|position has been filled|posting has expired|job not found|page not found|404 not found/i.test(`${document.title}\n${body.slice(0, 3000)}`);
    const blocked = detectBlocked(ldJob?.description ? 1 : 0);
    const embeddedPdfElement = firstElement(['embed[type="application/pdf"]', 'object[type="application/pdf"]']);
    const explicitPdfLink = firstElement([
      'a[data-ph-at-id="job-document"][href*=".pdf" i]',
      'a[data-job-document][href*=".pdf" i]'
    ]) || [...document.querySelectorAll('a[href*=".pdf" i]')].find(element =>
      /^(job description|job posting|position description)( pdf)?$/i.test(cleanText(element.textContent, 100))
    ) || null;
    const pdfElement = embeddedPdfElement || explicitPdfLink;
    const pdfUrl = /\.pdf(?:$|[?#])/i.test(location.href)
      ? canonicalUrl(location.href)
      : canonicalUrl(pdfElement?.src || pdfElement?.data || pdfElement?.href || '');
    let applyElement = firstElement([
      'a[data-ph-at-id="apply-link"]', 'a[data-ph-at-id="job-apply-link"]',
      'a[href*="/apply" i]'
    ]);
    if (!applyElement) {
      applyElement = [...document.querySelectorAll('a[href]')].find(element =>
        isVisible(element) && /^(apply|apply now|start application)$/i.test(cleanText(element.textContent, 80))
      ) || null;
    }
    const applyUrl = canonicalUrl(applyElement?.href || '');

    const title = ldJob?.title || firstText([
      '[data-ph-at-id="job-title"]', '[data-automation-id="jobPostingHeader"]',
      '.posting-headline h2', '.iCIMS_Header h1', 'h1'
    ], document, 500);
    const description = ldJob?.description || detailDescription(platform);
    return {
      mode: 'detail',
      url: canonicalUrl(location.href),
      platform,
      title,
      company: ldJob?.company || firstText(['[data-ph-at-id="company-name"]', '[class*="company" i]'], document, 500),
      // Same value, but only when it came from a source that actually names the
      // hiring organization. The `[class*="company"]` fallback above regularly
      // catches nav chrome and boilerplate, which is fine for a scan you review
      // but not for a one-click save that writes the field unattended.
      companyConfident: ldJob?.company
        || cleanText(document.querySelector('meta[property="og:site_name"]')?.content || '', 200),
      location: ldJob?.location || firstText(['[data-ph-at-id="job-location"]', '[data-automation-id="locations"]', '[class*="location" i]'], document, 500),
      requisitionId: ldJob?.requisitionId || requisitionFromUrl(location.href),
      postedDate: ldJob?.postedDate || firstText(['time', '[data-automation-id="postedOn"]'], document, 100),
      description,
      descriptionSource: ldJob?.description ? 'jsonld_detail' : (description ? `${platform}_dom` : ''),
      applyUrl,
      pdfUrl,
      expired,
      blocked
    };
  }

  function listingFingerprint() {
    return collectListingJobs(detectPlatform()).map(job => job.requisitionId || job.url).sort().join('|');
  }

  function waitForMutation(timeoutMs, previousUrl, previousFingerprint) {
    return new Promise(resolve => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        observer.disconnect();
        clearTimeout(timer);
        resolve({
          changed: location.href !== previousUrl || listingFingerprint() !== previousFingerprint,
          url: canonicalUrl(location.href),
          count: collectListingJobs(detectPlatform()).length
        });
      };
      const observer = new MutationObserver(() => {
        if (location.href !== previousUrl || listingFingerprint() !== previousFingerprint) finish();
      });
      observer.observe(document.body || document.documentElement, { childList: true, subtree: true });
      const timer = setTimeout(finish, timeoutMs);
    });
  }

  async function clickNext(options = {}) {
    const control = findPaginationControl('next');
    const controlUrl = canonicalUrl(control?.getAttribute('href') || '');
    if (!control || controlUrl) return { clicked: false, url: controlUrl };
    const previousUrl = location.href;
    const previousFingerprint = listingFingerprint();
    const waiting = waitForMutation(Math.min(5000, Math.max(500, options.timeoutMs || 3000)), previousUrl, previousFingerprint);
    control.click();
    const result = await waiting;
    return { clicked: true, ...result };
  }

  async function clickFirst(options = {}) {
    const control = findPaginationControl('first');
    const controlUrl = canonicalUrl(control?.getAttribute('href') || '');
    if (!control || controlUrl) return { clicked: false, url: controlUrl };
    const previousUrl = location.href;
    const previousFingerprint = listingFingerprint();
    const waiting = waitForMutation(Math.min(5000, Math.max(500, options.timeoutMs || 3000)), previousUrl, previousFingerprint);
    control.click();
    const result = await waiting;
    return { clicked: true, ...result };
  }

  async function advanceInfiniteScroll(options = {}) {
    const previousUrl = location.href;
    const previousFingerprint = listingFingerprint();
    const loadMore = [...document.querySelectorAll('button,a')].find(element =>
      isVisible(element) && /^(load more|show more|more jobs|view more jobs)$/i.test(cleanText(element.textContent, 80))
    );
    const waiting = waitForMutation(Math.min(5000, Math.max(500, options.timeoutMs || 3000)), previousUrl, previousFingerprint);
    if (loadMore) loadMore.click();
    else window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'auto' });
    const result = await waiting;
    return { attempted: true, usedButton: Boolean(loadMore), ...result };
  }

  globalThis.__jafJobScraper = {
    inspectListing,
    inspectDetail,
    clickNext,
    clickFirst,
    advanceInfiniteScroll
  };
})();
