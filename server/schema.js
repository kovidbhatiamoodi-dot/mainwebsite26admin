// The content types the admin panel manages. This file is the single source of truth: the admin UI builds its lists and forms
// from it (GET /api/admin/schema), the API validates every write against it, and the public API serves it to the website.
//
// To add a new kind of content: add an entry here. No database migration is needed (items are stored as JSON).
//
// Field types:
//   text, textarea, number, url, image (an upload or a link), date (YYYY-MM-DD), time (HH:MM, 24h),
//   select (one of `options`), list (a list of short texts), ref (the id of an item in another collection)
// Field options: required, help, default, unique (no two items may share the value, ignoring case and spaces),
//   showIf: { field: value | [values] } (only shown/kept when another field matches)
//   emptyLabel (optional select/ref): what an empty choice means, e.g. "No heading"; also the admin list's group for such items
// Collection options:
//   titleField   the field shown as the item's name in lists
//   groupBy      list items in groups by this field (ordering is per group, e.g. sponsors per tier)
//   orderable    false: items are sorted by `sortBy` instead of dragged into order
//   sortBy       fields to sort by when not orderable
//   importKey    fields that identify an item in an Excel import: a row matching an existing item updates it instead of adding a copy

// One list of categories for the Events page and the Live Now timeline. `live` is the category's name on Live Now;
// `page: false` keeps it off the Events page (competitions have their own section elsewhere on the site).
export const EVENT_CATEGORIES = [
  { value: 'concerts', label: 'Concerts', live: 'Concerts' },
  { value: 'proshows', label: 'Proshows', live: 'Proshows' },
  { value: 'workshops', label: 'Workshops', live: 'Workshops' },
  { value: 'humourfest', label: 'Humourfest', live: 'Humourfest' },
  { value: 'world-fiesta', label: 'World Fiesta', live: 'World Fiesta' },
  { value: 'imf', label: 'IMF (International Music Festival)', live: 'IMF' },
  { value: 'informals', label: 'Informals', live: 'Informals' },
  { value: 'competitions', label: 'Competitions', live: 'Competitions', page: false },
];
const ALL_BUT = (...not) => EVENT_CATEGORIES.map((c) => c.value).filter((c) => !not.includes(c));

export const COLLECTIONS = {
  sponsorTiers: {
    label: 'Sponsor tiers', singular: 'Tier', titleField: 'name',
    help: 'The sponsor sections on the Sponsors page, in order. Drag to reorder sections. A tier can hide its heading, so its logos simply follow the section above (like the main block on the current moodi.org).',
    fields: {
      name: { type: 'text', label: 'Tier name', required: true, unique: true },
      size: {
        type: 'select', label: 'Card size', required: true, default: 'partner',
        options: [
          { value: 'title', label: 'Large (Title sponsor)' },
          { value: 'cotitle', label: 'Medium (Co-title)' },
          { value: 'partner', label: 'Small (Partner)' },
        ],
      },
      heading: {
        type: 'select', label: 'Heading', required: true, default: 'show', help: 'Hide it for a group of logos with no title above them.',
        options: [{ value: 'show', label: 'Show the tier name as a heading' }, { value: 'hide', label: 'No heading (logos only)' }],
      },
    },
  },

  sponsors: {
    label: 'Sponsors', singular: 'Sponsor', titleField: 'name', groupBy: 'tier', imageField: 'logo', importKey: ['name'],
    help: 'Drag to set the order within each tier. Manage or add tiers under Sponsor tiers. Use the "No heading" tier for logos with no title above them.',
    fields: {
      name: { type: 'text', label: 'Brand name', required: true },
      logo: { type: 'image', label: 'Logo', required: true, help: 'PNG, WebP or SVG with a transparent or white background works best.' },
      tier: { type: 'ref', label: 'Tier', required: true, collection: 'sponsorTiers', help: 'Pick "No heading" for logos shown with no title, right after the co-titles.' },
      role: { type: 'text', label: 'Role', help: 'Shown under the name, e.g. "Official Beverage Partner". Optional.' },
      url: { type: 'url', label: 'Website' },
    },
  },

  merch: {
    label: 'Merch', singular: 'Product', titleField: 'name', imageField: 'image',
    fields: {
      name: { type: 'text', label: 'Product name', required: true },
      image: { type: 'image', label: 'Product image' },
      price: { type: 'text', label: 'Price', help: 'As it should appear, e.g. "₹499".' },
      link: { type: 'url', label: '"Explore Now" link', help: 'The store page for this product.' },
    },
  },

  events: {
    label: 'Events', singular: 'Event', titleField: 'name', groupBy: 'category', imageField: 'image', importKey: ['name', 'day', 'start'],
    help: 'Each event shows on the Events page in its category, on the Live Now timeline at its day and time, and in the app: enter it once here. Until it has a day, times and a venue it shows on the Events page only. Competitions show on Live Now only. Concerts are the Events carousel (5 cards look best). Drag to set the order on the Events page; Live Now always sorts by time.',
    fields: {
      category: { type: 'select', label: 'Category', required: true, default: 'proshows', options: EVENT_CATEGORIES },
      name: { type: 'text', label: 'Event name', required: true, help: 'For concerts and proshows: the headliner / artist.' },
      day: { type: 'ref', label: 'Day', collection: 'days', emptyLabel: 'Not announced yet' },
      start: { type: 'time', label: 'Starts', help: 'Leave empty if not announced yet.' },
      end: { type: 'time', label: 'Ends', help: 'Times before 6:00 AM count as the night of that day.' },
      venue: { type: 'ref', label: 'Venue', collection: 'venues', emptyLabel: 'Not announced yet' },
      status: { type: 'select', label: 'Status', default: '', options: [{ value: '', label: 'On time' }, { value: 'delayed', label: 'Delayed' }, { value: 'shifted', label: 'Shifted' }] },
      report: { type: 'time', label: 'Reporting time', help: 'When participants should arrive (competitions, workshops).', showIf: { category: ALL_BUT('concerts', 'proshows') } },
      artist: { type: 'text', label: 'Host / artist', help: 'Shown on Live Now under the title, if different from the event name.' },
      image: { type: 'image', label: 'Poster' },
      details: { type: 'textarea', label: 'Details' },
      tracks: { type: 'list', label: 'Top tracks', showIf: { category: 'concerts' } },
      listen: { type: 'url', label: 'Listen link', help: 'Spotify / YouTube link for the headphones button.', showIf: { category: 'concerts' } },
      link: { type: 'url', label: 'Register / more info link', showIf: { category: ALL_BUT('concerts') } },
      appCategory: {
        type: 'select', label: 'Category in the app', default: '', help: 'The app has its own categories. Automatic fits most events; pick Talk or Concert for proshows that are one.',
        options: [{ value: '', label: 'Automatic' }, ...['music', 'concert', 'comedy', 'dance', 'art', 'talk', 'other'].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) }))],
      },
    },
  },

  days: {
    label: 'Festival days', singular: 'Day', titleField: 'label',
    help: 'The day tabs on the Live Now page, in order.',
    fields: {
      date: { type: 'date', label: 'Date', required: true, unique: true },
      label: { type: 'text', label: 'Tab label', required: true, unique: true, help: 'e.g. "Dec 21". This is how the day appears in every Day dropdown.' },
    },
  },

  venues: {
    label: 'Venues', singular: 'Venue', titleField: 'name', importKey: ['name'],
    help: 'Every Venue dropdown lists these. Add a venue here once and pick it everywhere else.',
    fields: {
      name: { type: 'text', label: 'Name', required: true, unique: true },
      landmark: { type: 'text', label: 'Nearby landmark' },
      walk: { type: 'text', label: 'Walk from main gate (minutes)' },
      maps: { type: 'url', label: 'Google Maps link', help: 'Left empty, a Maps search for the venue name is used.' },
      lat: { type: 'number', label: 'Latitude', help: 'Where the app puts the venue on its campus map. Without it, events here are not sent to the app.' },
      lng: { type: 'number', label: 'Longitude' },
    },
  },

  teams: {
    label: 'Contact teams', singular: 'Team', titleField: 'name',
    help: 'The team tabs on the Contact page, in order.',
    fields: {
      name: { type: 'text', label: 'Team name', required: true, unique: true },
    },
  },

  people: {
    label: 'Contact people', singular: 'Person', titleField: 'name', groupBy: 'team', imageField: 'photo', importKey: ['name', 'team'],
    fields: {
      name: { type: 'text', label: 'Name', required: true },
      team: { type: 'ref', label: 'Team', required: true, collection: 'teams' },
      role: { type: 'text', label: 'Role' },
      phone: { type: 'text', label: 'Phone' },
      photo: { type: 'image', label: 'Photo' },
      instagram: { type: 'url', label: 'Instagram' },
      linkedin: { type: 'url', label: 'LinkedIn' },
      whatsapp: { type: 'url', label: 'WhatsApp link' },
    },
  },
};

export const isCollection = (name) => Object.hasOwn(COLLECTIONS, name);
