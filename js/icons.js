// Minimal line icons for drink types. 24×24 grid, drawn with round 1.8 px strokes
// in currentColor so they follow the theme's accent and ink colors.
export const DRINK_ICON_PATHS = {
  // Mug with foam and handle
  beer: [
    'M5.5 7h9v11a2 2 0 0 1-2 2h-5a2 2 0 0 1-2-2z',
    'M14.5 10h1.75a2.25 2.25 0 0 1 2.25 2.25v2a2.25 2.25 0 0 1-2.25 2.25H14.5',
    'M5.5 4.5c1-.9 2.2-.9 3 0 .8-.9 2.2-.9 3 0 .8-.9 2-.9 3 0',
  ],
  // Stemmed glass with a wine line
  wine: [
    'M7.5 3.5h9l.45 4.25a4.95 4.95 0 0 1-9.9 0z',
    'M7.3 7.5h9.4',
    'M12 12.75v7.25',
    'M8.5 20.5h7',
  ],
  // Rocks glass with an ice cube
  spirits: [
    'M5.5 6h13l-1.25 12.4a1.8 1.8 0 0 1-1.8 1.6h-6.9a1.8 1.8 0 0 1-1.8-1.6z',
    'M6.3 11.5h11.4',
    'M10 13.6l3.1-.9.9 3.1-3.1.9z',
  ],
  // Martini glass with olive on a pick
  cocktail: [
    'M4.5 5h15L12 13z',
    'M12 13v7',
    'M8.5 20.5h7',
    'M14.3 7l3-4.5',
    'M12 7.9a1.4 1.4 0 1 0 2.8 0a1.4 1.4 0 1 0 -2.8 0',
  ],
  // Bottle with label band
  other: [
    'M10 2.5h4',
    'M10.5 2.5v3.4c0 .7-.3 1.4-.9 1.9l-1.3 1.1a2.5 2.5 0 0 0-.8 1.8V19a1.5 1.5 0 0 0 1.5 1.5h6a1.5 1.5 0 0 0 1.5-1.5v-8.3a2.5 2.5 0 0 0-.8-1.8l-1.3-1.1c-.6-.5-.9-1.2-.9-1.9V2.5',
    'M7.5 12.5h9M7.5 16.5h9',
  ],
};

const SVGNS = 'http://www.w3.org/2000/svg';

export function drinkIcon(type, className = 'drink-svg') {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const d of DRINK_ICON_PATHS[type] || DRINK_ICON_PATHS.other) {
    const p = document.createElementNS(SVGNS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}
