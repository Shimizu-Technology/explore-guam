import { DISCLAIMERS, MODELED_FEATURES_NOTICE, SOURCE_CREDITS } from '../data/sources';
import { iconAlert, iconClose, iconExternalLink } from './icons';

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderSourcesModalMarkup(): string {
  const sourceItems = SOURCE_CREDITS.map((credit) => {
    const badgeClass =
      credit.status === 'active' ? 'source-badge--active' : 'source-badge--planned';
    const badgeText = credit.status === 'active' ? 'Active in map' : 'Planned 3D layer';
    const licenseLink = credit.licenseUrl
      ? `<a class="source-link" href="${escapeHtml(credit.licenseUrl)}" target="_blank" rel="noopener noreferrer">
           License (${escapeHtml(credit.license)}) ${iconExternalLink()}
         </a>`
      : '';

    return `<li class="source-item">
      <div class="source-item-top">
        <h4 class="source-item-title">${escapeHtml(credit.title)}</h4>
        <span class="source-badge ${badgeClass}">${badgeText}</span>
      </div>
      <p class="source-meta"><strong>Agency &amp; vintage:</strong> ${escapeHtml(credit.agency)} · ${escapeHtml(credit.vintage)}</p>
      <p class="source-meta"><strong>License:</strong> ${escapeHtml(credit.license)}</p>
      <p class="source-meta"><strong>Provenance:</strong> ${escapeHtml(credit.provenance)}</p>
      <p class="source-meta"><strong>Transformations &amp; edits:</strong> ${escapeHtml(credit.edits)}</p>
      <div class="source-links">
        <a class="source-link" href="${escapeHtml(credit.sourceUrl)}" target="_blank" rel="noopener noreferrer">
          Source reference ${iconExternalLink()}
        </a>
        ${licenseLink}
      </div>
    </li>`;
  }).join('\n');

  const disclaimerItems = DISCLAIMERS.map((line) => `<li>${escapeHtml(line)}</li>`).join('\n');

  return `<div class="modal-backdrop" data-testid="sources-backdrop" hidden>
    <div
      class="modal-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sources-modal-title"
      data-testid="sources-dialog"
      tabindex="-1"
    >
      <div class="modal-header">
        <h2 class="modal-title" id="sources-modal-title">Sources, Provenance &amp; Notices</h2>
        <button
          type="button"
          class="icon-btn"
          data-testid="sources-close-btn"
          aria-label="Close Sources and Credits"
        >
          ${iconClose()}
        </button>
      </div>
      <div class="modal-content">
        <section class="warning-box" aria-label="Important map notices">
          <h3 class="warning-box-title">${iconAlert()} Not for navigation · Reference only</h3>
          <ul class="warning-list">
            ${disclaimerItems}
          </ul>
        </section>

        <section>
          <h3 class="section-heading">Modeled &amp; illustrative features</h3>
          <p class="modeled-copy">${escapeHtml(MODELED_FEATURES_NOTICE)}</p>
        </section>

        <section>
          <h3 class="section-heading">Geographic inputs &amp; credits (EPSG:8693)</h3>
          <ul class="source-list">
            ${sourceItems}
          </ul>
        </section>
      </div>
    </div>
  </div>`;
}

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const selector = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => !el.hasAttribute('hidden') && el.offsetParent !== null,
  );
}
