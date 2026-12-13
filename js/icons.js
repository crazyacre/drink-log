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
  // Punch bowl with ladle
  punch: [
    'M3.5 10.5h17c0 4.2-3.8 7.25-8.5 7.25s-8.5-3.05-8.5-7.25z',
    'M10 17.6l-.6 2.9h5.2l-.6-2.9',
    'M14.75 10.5l3.6-6.6',
    'M18.35 3.9l1.65.95',
  ],
  // Bottle with label band
  other: [
    'M10 2.5h4',
    'M10.5 2.5v3.4c0 .7-.3 1.4-.9 1.9l-1.3 1.1a2.5 2.5 0 0 0-.8 1.8V19a1.5 1.5 0 0 0 1.5 1.5h6a1.5 1.5 0 0 0 1.5-1.5v-8.3a2.5 2.5 0 0 0-.8-1.8l-1.3-1.1c-.6-.5-.9-1.2-.9-1.9V2.5',
    'M7.5 12.5h9M7.5 16.5h9',
  ],
};

const SVGNS = 'http://www.w3.org/2000/svg';

// Home-screen icon glyphs (app icon picker). Same drawings as the drink icons,
// plus a plain glass with a fill line as the default.
export const HOME_GLYPHS = ['glass', 'beer', 'wine', 'cocktail', 'punch'];
export const HOME_GLYPH_PATHS = {
  glass: ['M5.5 4h13l-1.4 14.2a2 2 0 0 1-2 1.8h-6.2a2 2 0 0 1-2-1.8z', 'M6.4 9.25h11.2'],
  beer: DRINK_ICON_PATHS.beer,
  wine: DRINK_ICON_PATHS.wine,
  cocktail: DRINK_ICON_PATHS.cocktail,
  punch: DRINK_ICON_PATHS.punch,
};

export const UI_ICON_PATHS = {
  edit: ['M4.5 19.5l1-4.2L16 4.8a1.9 1.9 0 0 1 2.7 0l.5.5a1.9 1.9 0 0 1 0 2.7L8.7 18.5z', 'M14.5 6.3l3.2 3.2'],
};

export function lineIcon(paths, className = 'drink-svg') {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const d of paths) {
    const p = document.createElementNS(SVGNS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

export function drinkIcon(type, className = 'drink-svg') {
  return lineIcon(DRINK_ICON_PATHS[type] || DRINK_ICON_PATHS.other, className);
}
