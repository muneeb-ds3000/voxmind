import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SOURCE_ROOT = path.resolve(
  process.argv[2] || 'E:\\TECHROBO\\FYP\\Diagram',
);
const DRAWIO_WEBAPP = path.join(SOURCE_ROOT, 'drawio-dev', 'src', 'main', 'webapp');
const EXCALI_DIR = path.join(SOURCE_ROOT, 'excali diagram');
const OUT_ROOT = path.join(REPO_ROOT, 'frontend', 'public', 'diagram-packs');
const OUT_PACKS_DIR = path.join(OUT_ROOT, 'packs');

// ---------------------------------------------------------------------------
// Pack Definitions:
//   - 12 Extended Shape Packs (`kind: 'shape'`, mapped into `CORE_CATEGORIES`)
//   - 6 Pure Vendor/App Icon Libraries (`kind: 'icon'`, shown in `Icons` tab)
// ---------------------------------------------------------------------------

const PACK_METADATA = [
  // --- 12 Extended Shape Packs (`kind: 'shape'`) ---
  {
    id: 'shapes-basic',
    label: 'Extended Basic Shapes, Arrows & Polygons',
    description: 'Draw.io Basic/Block Arrows & Excalidraw 3D, Stars, Polygons, Bubbles, Clouds & Banners.',
    category: 'Basic Shapes, Arrows & Callouts',
    targetCategory: 'Basic Shapes, Arrows & Callouts',
    kind: 'shape',
    defaultEnabled: true,
  },
  {
    id: 'shapes-flowchart',
    label: 'Extended Flowchart & Process Stencils',
    description: 'Full ISO 5807 Draw.io Flowchart stencils and extended process/control symbols.',
    category: 'Flowchart (ISO 5807)',
    targetCategory: 'Flowchart (ISO 5807)',
    kind: 'shape',
    defaultEnabled: true,
  },
  {
    id: 'shapes-erd',
    label: 'Extended ERD & Data Vault Notation',
    description: 'Data Vault and extended DB Engineering entity-relationship modelling notation.',
    category: 'ERD / Database Schema',
    targetCategory: 'ERD / Database Schema',
    kind: 'shape',
    defaultEnabled: true,
  },
  {
    id: 'shapes-bpmn',
    label: 'Extended BPMN 2.0 Events & Choreographies',
    description: 'Full Draw.io BPMN 2.0 event markers, choreographies, conversations & gateways.',
    category: 'BPMN 2.0',
    targetCategory: 'BPMN 2.0',
    kind: 'shape',
    defaultEnabled: true,
  },
  {
    id: 'shapes-architecture',
    label: 'Extended System Design, C4 & Event Storming',
    description: 'Hexagonal Architecture, System Design, DDD, Event Storming, Team Topologies & Wardley Maps.',
    category: 'C4 Model',
    targetCategory: 'C4 Model',
    kind: 'shape',
    defaultEnabled: true,
  },
  {
    id: 'shapes-dfd',
    label: 'Extended Data Flow, Information Arch & Org Charts',
    description: 'Data Flow, Data Processing, Information Architecture & Organization Chart shapes.',
    category: 'Data Flow Diagrams (DFD)',
    targetCategory: 'Data Flow Diagrams (DFD)',
    kind: 'shape',
    defaultEnabled: true,
  },
  {
    id: 'shapes-uml-structural',
    label: 'Extended UML Structural & ER Stencils',
    description: 'Extended UML Component, Deployment & Structural ER diagram stencils.',
    category: 'UML 2.5 — Structural',
    targetCategory: 'UML 2.5 — Structural',
    kind: 'shape',
    defaultEnabled: true,
  },
  {
    id: 'shapes-uml-behavioral',
    label: 'Extended UML Activity & Stick Figure Actors',
    description: 'UML Activity nodes, state symbols, and collaborative actor/stick-figure diagram shapes.',
    category: 'UML 2.5 — Behavioral',
    targetCategory: 'UML 2.5 — Behavioral',
    kind: 'shape',
    defaultEnabled: true,
  },
  {
    id: 'shapes-cs-math',
    label: 'Extended Algorithms, Arrays, Deep Learning & Math',
    description: 'Arrays, Linked Lists, Deep Learning layers, DSP, Data Science, Math & Coordinate Grids.',
    category: 'CS, Algorithms, AI & Math',
    targetCategory: 'CS, Algorithms, AI & Math',
    kind: 'shape',
    defaultEnabled: true,
  },
  {
    id: 'shapes-wireframes',
    label: 'Extended UI Wireframes, Mockups & Screen Layouts',
    description: 'Draw.io UI Mockups, Sitemaps, Android/Bootstrap frames, forms, charts & sticky notes.',
    category: 'UI Wireframes & Mockups',
    targetCategory: 'UI Wireframes & Mockups',
    kind: 'shape',
    defaultEnabled: true,
  },
  {
    id: 'shapes-enterprise',
    label: 'Extended Enterprise, ArchiMate, EIP & Lean VSM',
    description: 'Draw.io Enterprise Integration Patterns, Lean Value Stream, ArchiMate & Message Queue notation.',
    category: 'Enterprise & Systems (ArchiMate, SysML, EIP)',
    targetCategory: 'Enterprise & Systems (ArchiMate, SysML, EIP)',
    kind: 'shape',
    defaultEnabled: true,
  },
  {
    id: 'shapes-engineering',
    label: 'Electrical Circuits, Logic Gates, P&ID & Floorplans',
    description: 'IEEE/IEC Logic Gates, Analog Circuits, Fluid Power, Process P&ID, Chemistry & Floorplans.',
    category: 'Engineering, Circuits & P&ID',
    targetCategory: 'Engineering, Circuits & P&ID',
    kind: 'shape',
    defaultEnabled: true,
  },

  // --- 6 Pure Icon Libraries (`kind: 'icon'`) ---
  {
    id: 'aws',
    label: 'AWS Architecture Icons (v4 & 3D)',
    description:
      '1,000+ AWS Compute, Storage, Database, Networking, ML, Security & 3D icons with authentic AWS category colors.',
    category: 'Cloud Providers',
    kind: 'icon',
    defaultEnabled: true,
  },
  {
    id: 'azure',
    label: 'Microsoft Azure & Fabric Icons',
    description:
      'Official Azure v2 SVG icons plus Microsoft Fabric architecture symbols.',
    category: 'Cloud Providers',
    kind: 'icon',
    defaultEnabled: true,
  },
  {
    id: 'gcp-cloud',
    label: 'GCP, Oracle, Alibaba, IBM & SaaS Icons',
    description:
      'Google Cloud, Oracle OCI, Alibaba Cloud, IBM Cloud, Cloudflare, SAP, Salesforce & Dynamics icons.',
    category: 'Cloud Providers',
    kind: 'icon',
    defaultEnabled: true,
  },
  {
    id: 'devops-data',
    label: 'Kubernetes, DevOps, Data Stack & Tech Logos',
    description:
      'Kubernetes, Kafka, Snowflake, Databricks, HashiCorp, Redis, Grafana, ELK, Veeam, Citrix & Atlassian icons.',
    category: 'DevOps & Data',
    kind: 'icon',
    defaultEnabled: true,
  },
  {
    id: 'networking',
    label: 'Cisco, Security & Server Rack Icons',
    description:
      'Cisco 19, Cisco SAFE, Networks v2, Active Directory, Fortinet, CyberArk, Allied Telesis & Hardware Racks.',
    category: 'Networking & Security',
    kind: 'icon',
    defaultEnabled: true,
  },
  {
    id: 'ui-icons',
    label: 'Microsoft Office, Material, iOS & Web Icons',
    description:
      'Office suite symbols, Office Databases, Web logos, iOS7, Google Material Icons, Clocks & Signs.',
    category: 'Office & Pictograms',
    kind: 'icon',
    defaultEnabled: true,
  },
];

// Excalidraw exclusion sets verified during full repository audit
const EXCALI_DECORATIVE_OR_SKIP = new Set([
  'baby-characters.excalidrawlib',
  'barotrauma.excalidrawlib',
  'boardgame.excalidrawlib',
  'body-builder-kit-1.excalidrawlib',
  'character-kit-1.excalidrawlib',
  'chess-set.excalidrawlib',
  'chickens.excalidrawlib',
  'christmas-essentials.excalidrawlib',
  'despair.excalidrawlib',
  'dnd-ttrpg-battle-map-creature-tokens.excalidrawlib',
  'dnd-writing-icons-for-dm.excalidrawlib',
  'emojis.excalidrawlib',
  'female-heads-diverse.excalidrawlib',
  'football-icons.excalidrawlib',
  'golang-gophers.excalidrawlib',
  'halloween-elements.excalidrawlib',
  'head-builder-kit-1.excalidrawlib',
  'hearts.excalidrawlib',
  'japanese-pitch-accent-graphs-template-collection.excalidrawlib',
  'male-heads-diverse-1.excalidrawlib',
  'picasso-s-line-drawings.excalidrawlib',
  'playing-cards.excalidrawlib',
  'random-figure-drawings.excalidrawlib',
  'robots.excalidrawlib',
  'simple-characters.excalidrawlib',
  'some-handdrawn-signs.excalidrawlib',
  'synths-and-fx.excalidrawlib',
  'ttrpg-clocks.excalidrawlib',
  'ultimate-frisbee.excalidrawlib',
  'valentine-s-day.excalidrawlib',
  'yellow-box.excalidrawlib',
  // Superseded duplicates covered cleanly by Draw.io v2/v4/v19
  'aws-architecture-icons (1).excalidrawlib',
  'aws-architecture-icons.excalidrawlib',
  'aws-serverless-icons-v2.excalidrawlib',
  'aws-serverless.excalidrawlib',
  'aws-simple-icons.excalidrawlib',
  'azure-cloud-services.excalidrawlib',
  'azure-compute.excalidrawlib',
  'azure-containers.excalidrawlib',
  'azure-general.excalidrawlib',
  'azure-network.excalidrawlib',
  'azure-storage.excalidrawlib',
  'microsoft-azure-cloud-icons.excalidrawlib',
  'misc-azure-icons.excalidrawlib',
  'gcp-icons.excalidrawlib',
  'kubernetes-icons.excalidrawlib',
  'kubernetes-icons-set.excalidrawlib',
  'Logic-Gates.excalidrawlib',
  'logic-gates (1).excalidrawlib',
  'veeam.excalidrawlib',
  'veeam_unofficial.excalidrawlib',
  'snowflake.excalidrawlib',
  'bpmn.excalidrawlib',
  'decision-flow-control.excalidrawlib',
  'original-google-architecture-icons.excalidrawlib',
]);

// Superseded legacy Draw.io stencil packs
const DRAWIO_SKIP_PREFIXES = [
  'aws/',
  'aws2/',
  'aws3.xml',
  'azure.xml',
  'mscae/',
  'gcp/',
  'atlassian.xml',
  'citrix.xml',
  'kubernetes.xml',
  'cisco/',
  'networks.xml',
  'ibm.xml',
  'veeam/veeam.xml',
  'veeam/2d.xml',
  'veeam/3d.xml',
  'signs/animals.xml',
  'signs/food.xml',
  'signs/sports.xml',
];

const FLOWCHART_DB_STORAGE_NAMES = new Set([
  'database',
  'direct_data',
  'sequential_data',
  'stored_data',
  'internal_storage',
  'merge_or_storage',
]);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
}

function titleCase(str) {
  return String(str || '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function escAttr(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function fmtNum(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '0';
  return Number(num.toFixed(2)).toString();
}

function defaultCardinalPorts() {
  return [
    { id: 'n', x: 0.5, y: 0, side: 'top' },
    { id: 'e', x: 1, y: 0.5, side: 'right' },
    { id: 's', x: 0.5, y: 1, side: 'bottom' },
    { id: 'w', x: 0, y: 0.5, side: 'left' },
  ];
}

function sideFromNormalized(x, y) {
  const distTop = y;
  const distBottom = 1 - y;
  const distLeft = x;
  const distRight = 1 - x;
  const minDist = Math.min(distTop, distBottom, distLeft, distRight);
  if (minDist === distTop) return 'top';
  if (minDist === distBottom) return 'bottom';
  if (minDist === distLeft) return 'left';
  return 'right';
}

function computeScaledDimensions(w, h, maxBox = 96, minBox = 44) {
  const safeW = Number.isFinite(w) && w > 1 ? w : 64;
  const safeH = Number.isFinite(h) && h > 1 ? h : 64;
  const scale = Math.min(
    maxBox / Math.max(safeW, safeH),
    Math.max(1, minBox / Math.min(safeW, safeH)),
  );
  return {
    width: Math.max(40, Math.min(240, Math.round(safeW * scale))),
    height: Math.max(40, Math.min(200, Math.round(safeH * scale))),
  };
}

function inferTags(name, category, subcat) {
  const words = new Set(
    `${name} ${category} ${subcat}`
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 2),
  );
  return [...words].slice(0, 12).join(' ');
}

function isPureWhiteColor(val) {
  const low = String(val || '').trim().toLowerCase();
  return (
    low === '#fff' ||
    low === '#ffffff' ||
    low === 'white' ||
    low === 'rgb(255,255,255)' ||
    low === 'rgb(255, 255, 255)'
  );
}

function isNearBlackColor(val) {
  const low = String(val || '').trim().toLowerCase();
  return (
    low === '#000' ||
    low === '#000000' ||
    low === 'black' ||
    low === '#111' ||
    low === '#111111' ||
    low === '#1e1e1e' ||
    low === '#1e293b' ||
    low === '#222' ||
    low === '#222222' ||
    low === '#232f3d' ||
    low === '#232f3e' ||
    low === '#333' ||
    low === '#333333' ||
    low === '#343a40'
  );
}

/**
 * Strip opaque full-bleed white background `<rect>` elements and normalize
 * monochrome pure-white / near-black icons so every icon looks sharp without
 * white card boxes on both dark and light themes.
 */
function stripWhiteBgAndNormalizeContrast(svgBody, viewBox, colorMode) {
  const vbParts = String(viewBox || '0 0 100 100')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const vw = vbParts[2] > 0 ? vbParts[2] : 100;
  const vh = vbParts[3] > 0 ? vbParts[3] : 100;

  let body = String(svgBody || '');

  // 1. Remove or theme-adapt any full-bleed white background <rect>
  body = body.replace(/<rect\b([^>]*?)\s*\/>/gi, (full, attrs) => {
    const fillMatch = /\bfill\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const styleFillMatch = /\bstyle\s*=\s*["'][^"']*?\bfill\s*:\s*([^;"']+)/i.exec(attrs);
    const rawFill = fillMatch ? fillMatch[1] : styleFillMatch ? styleFillMatch[1] : '';
    if (!isPureWhiteColor(rawFill)) return full;

    const wMatch = /\bwidth\s*=\s*["']([0-9.]+)(%?)(?:px)?["']/i.exec(attrs);
    const hMatch = /\bheight\s*=\s*["']([0-9.]+)(%?)(?:px)?["']/i.exec(attrs);
    const rw = wMatch ? (wMatch[2] === '%' ? (Number(wMatch[1]) / 100) * vw : Number(wMatch[1])) : 0;
    const rh = hMatch ? (hMatch[2] === '%' ? (Number(hMatch[1]) / 100) * vh : Number(hMatch[1])) : 0;
    if (rw < vw * 0.82 || rh < vh * 0.82) return full;

    const strokeMatch = /\bstroke\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const strokeVal = strokeMatch ? strokeMatch[1].trim().toLowerCase() : 'none';
    const hasVisibleStroke =
      strokeVal && strokeVal !== 'none' && strokeVal !== 'transparent' && !isPureWhiteColor(strokeVal);

    if (!hasVisibleStroke) {
      return '';
    }
    return full.replace(/\bfill\s*=\s*["'][^"']+["']/i, 'fill="var(--vm-node-fill)"');
  });

  // 2. Check color palette of remaining SVG elements
  const hasGradients = /<(linearGradient|radialGradient)\b/i.test(body);
  const paintValues = [];
  for (const m of body.matchAll(/(?:fill|stroke)\s*=\s*["']([^"']+)["']/gi)) {
    const c = m[1].trim().toLowerCase();
    if (!c || c === 'none' || c === 'transparent' || c.startsWith('url(')) continue;
    paintValues.push(c);
  }
  for (const m of body.matchAll(/(?:fill|stroke)\s*:\s*([^;"']+)/gi)) {
    const c = m[1].trim().toLowerCase();
    if (!c || c === 'none' || c === 'transparent' || c.startsWith('url(')) continue;
    paintValues.push(c);
  }

  let nextColorMode = colorMode;

  if (!hasGradients && paintValues.length > 0) {
    const anyColored = paintValues.some(
      (c) => !isPureWhiteColor(c) && !isNearBlackColor(c) && c !== 'var(--vm-node-fill)' && c !== 'var(--vm-node-stroke)' && c !== 'currentcolor',
    );
    const allPureWhite = !anyColored && paintValues.every((c) => isPureWhiteColor(c));
    const allNearBlack = !anyColored && paintValues.every((c) => isNearBlackColor(c));

    if (allPureWhite || allNearBlack) {
      const replaceWhiteOrBlack = (val) => {
        if (allPureWhite && isPureWhiteColor(val)) return 'var(--vm-node-stroke)';
        if (allNearBlack && isNearBlackColor(val)) return 'var(--vm-node-stroke)';
        return val;
      };
      body = body.replace(
        /\b(fill|stroke)\s*=\s*["']([^"']+)["']/gi,
        (_, attr, val) => `${attr}="${replaceWhiteOrBlack(val)}"`,
      );
      body = body.replace(
        /\b(fill|stroke)\s*:\s*([^;"']+)/gi,
        (_, prop, val) => `${prop}:${replaceWhiteOrBlack(val)}`,
      );
      nextColorMode = 'theme-tokens';
    }
  }

  return { svgBody: body, colorMode: nextColorMode };
}

// ---------------------------------------------------------------------------
// Extract Authentic Category Colors from Draw.io Sidebar-AWS4(b).js
// ---------------------------------------------------------------------------

function extractAws4PaletteMetadata() {
  const map = {};
  const files = ['Sidebar-AWS4.js', 'Sidebar-AWS4b.js'];
  for (const fn of files) {
    const full = path.join(DRAWIO_WEBAPP, 'js', 'diagramly', 'sidebar', fn);
    if (!fs.existsSync(full)) continue;
    const src = fs.readFileSync(full, 'utf8');
    const fnRegex = /Sidebar\.prototype\.addAWS4([A-Za-z0-9_]+)Palette\s*=\s*function[\s\S]*?\n\t\};/g;
    let m;
    while ((m = fnRegex.exec(src)) !== null) {
      const palName = m[1];
      const body = m[0];
      const varColors = {};
      for (const vmMatch of body.matchAll(/var\s+(n\d*)\s*=\s*([^\n]+);/g)) {
        const fc = vmMatch[2].match(/fillColor=(#[0-9a-fA-F]{6}|none)/);
        if (fc) varColors[vmMatch[1]] = fc[1];
      }
      for (const em of body.matchAll(/\b([a-zA-Z]\w*)\s*\+\s*'([^'\n]*)'(?:\s*\+\s*gn\s*\+\s*'\.([a-z0-9_]+))?/g)) {
        const col = varColors[em[1]];
        const rest = em[2];
        const gnSuffix = em[3];
        let iconName = gnSuffix || null;
        if (!iconName) {
          const resM = rest.match(/resIcon=mxgraph\.aws4\.([a-z0-9_]+)/i);
          if (resM) iconName = resM[1];
          else {
            const shM = rest.match(/^([a-z0-9_]+);/i);
            if (shM && shM[1] !== 'resourceIcon') iconName = shM[1];
          }
        }
        if (iconName) {
          const cleanSub = titleCase(palName.replace(/([a-z])([A-Z])/g, '$1 $2'));
          if (!map[iconName] || (col && col !== '#232F3D' && col !== '#1E262E')) {
            map[iconName] = { subcat: cleanSub, fill: col || null };
          }
        }
      }
    }
  }
  return map;
}

function routeDrawioStencilPack(key, rawShapeName, awsMeta) {
  const shapeSlug = slugify(rawShapeName);

  if (key === 'aws4.xml' || key === 'aws3d.xml') {
    const info = key === 'aws4.xml' ? awsMeta[shapeSlug] : null;
    const rawFill = info?.fill || null;
    const isNeutral =
      !rawFill ||
      rawFill === 'none' ||
      isNearBlackColor(rawFill) ||
      rawFill.toLowerCase() === '#5a6c86';
    return {
      packId: 'aws',
      category: key === 'aws3d.xml' ? 'AWS 3D' : `AWS · ${info?.subcat || 'Architecture'}`,
      subcategory: key === 'aws3d.xml' ? 'AWS 3D' : info?.subcat || 'General Resources',
      colorMode: key === 'aws3d.xml' ? 'brand-fixed' : isNeutral ? 'theme-tokens' : 'brand-fixed',
      defaultFill: key === 'aws3d.xml' ? null : isNeutral ? null : rawFill,
      labelPlacement: 'below',
      aspectLocked: true,
    };
  }

  if (
    key.startsWith('gcp') ||
    key === 'alibaba_cloud.xml' ||
    key === 'ibm_cloud.xml' ||
    key === 'cloudflare.xml' ||
    key === 'sap.xml' ||
    key === 'salesforce.xml' ||
    key === 'openstack.xml'
  ) {
    const labelMap = {
      gcp2: 'Google Cloud (GCP)',
      gcp3: 'GCP Icons',
      alibaba_cloud: 'Alibaba Cloud',
      ibm_cloud: 'IBM Cloud',
      cloudflare: 'Cloudflare',
      salesforce: 'Salesforce',
      openstack: 'OpenStack',
    };
    const defaultFillMap = {
      'cloudflare.xml': '#F38020',
      'gcp2.xml': '#4285F4',
      'gcp3.xml': '#4285F4',
    };
    const sub = labelMap[key.replace(/\.xml$/, '')] || titleCase(key.replace(/\.xml$/, ''));
    return {
      packId: 'gcp-cloud',
      category: 'Cloud Providers',
      subcategory: sub,
      colorMode: 'brand-fixed',
      defaultFill: defaultFillMap[key] || null,
      labelPlacement: 'below',
      aspectLocked: true,
    };
  }

  if (
    key.startsWith('kubernetes') ||
    key === 'atlassian2.xml' ||
    key === 'citrix2.xml' ||
    key === 'veeam/veeam2.xml' ||
    key === 'vvd.xml'
  ) {
    const sub = key.startsWith('kubernetes')
      ? 'Kubernetes'
      : titleCase(path.basename(key, '.xml').replace('2', ''));
    const defaultFill = key.startsWith('kubernetes')
      ? '#326CE5'
      : key === 'veeam/veeam2.xml'
        ? '#00B336'
        : null;
    return {
      packId: 'devops-data',
      category: 'DevOps & Infrastructure',
      subcategory: sub,
      colorMode: 'brand-fixed',
      defaultFill,
      labelPlacement: 'below',
      aspectLocked: true,
    };
  }

  if (
    key === 'cisco19.xml' ||
    key.startsWith('cisco_safe/') ||
    key === 'networks2.xml' ||
    key.startsWith('rack/') ||
    key === 'cabinets.xml'
  ) {
    const sub = key.startsWith('rack/')
      ? `Rack (${titleCase(path.basename(key, '.xml'))})`
      : titleCase(path.basename(key, '.xml').replace(/_/g, ' '));
    return {
      packId: 'networking',
      category: 'Networking & Hardware',
      subcategory: sub,
      colorMode: key.startsWith('rack/') || key === 'cabinets.xml' ? 'brand-fixed' : 'theme-tokens',
      defaultFill: null,
      labelPlacement: 'below',
      aspectLocked: true,
    };
  }

  if (
    key.startsWith('electrical/') ||
    key.startsWith('pid/') ||
    key === 'fluid_power.xml' ||
    key === 'floorplan.xml'
  ) {
    const sub = titleCase(path.basename(key, '.xml').replace(/_/g, ' '));
    const cat = key.startsWith('electrical/')
      ? 'Electrical & Logic'
      : key.startsWith('pid/')
        ? 'Process P&ID'
        : titleCase(key.replace(/\.xml$/, ''));
    return {
      packId: 'shapes-engineering',
      category: cat,
      subcategory: sub,
      colorMode: 'theme-tokens',
      defaultFill: null,
      labelPlacement: 'below',
      aspectLocked: true,
    };
  }

  if (key === 'office/databases.xml') {
    return {
      packId: 'ui-icons',
      category: 'Office & Workspace',
      subcategory: 'Office Databases',
      colorMode: 'brand-fixed',
      defaultFill: '#2072B8',
      labelPlacement: 'below',
      aspectLocked: true,
    };
  }

  if (key === 'flowchart.xml' && FLOWCHART_DB_STORAGE_NAMES.has(shapeSlug)) {
    return {
      packId: 'shapes-flowchart',
      category: 'Flowchart Storage & DB',
      subcategory: 'Flowchart Storage',
      colorMode: 'theme-tokens',
      defaultFill: null,
      labelPlacement: 'inside',
      aspectLocked: false,
    };
  }

  if (key === 'flowchart.xml') {
    return {
      packId: 'shapes-flowchart',
      category: 'Flowchart',
      subcategory: 'Extended ISO Stencils',
      colorMode: 'theme-tokens',
      defaultFill: null,
      labelPlacement: 'inside',
      aspectLocked: false,
    };
  }

  if (key === 'basic.xml' || key === 'arrows.xml') {
    const sub = key === 'arrows.xml' ? 'Block Arrows' : 'Basic Polygons & Stars';
    return {
      packId: 'shapes-basic',
      category: sub,
      subcategory: sub,
      colorMode: 'theme-tokens',
      defaultFill: null,
      labelPlacement: key === 'arrows.xml' ? 'below' : 'inside',
      aspectLocked: false,
    };
  }

  if (key === 'bpmn.xml') {
    return {
      packId: 'shapes-bpmn',
      category: 'BPMN 2.0',
      subcategory: 'Extended BPMN Stencils',
      colorMode: 'theme-tokens',
      defaultFill: null,
      labelPlacement: 'below',
      aspectLocked: false,
    };
  }

  if (key === 'eip.xml' || key === 'lean_mapping.xml') {
    const sub = key === 'eip.xml' ? 'Enterprise Integration' : 'Lean Value Stream';
    return {
      packId: 'shapes-enterprise',
      category: sub,
      subcategory: sub,
      colorMode: 'theme-tokens',
      defaultFill: null,
      labelPlacement: 'below',
      aspectLocked: false,
    };
  }

  if (
    key.startsWith('mockup/') ||
    key === 'sitemap.xml' ||
    key === 'android/android.xml' ||
    key === 'bootstrap.xml'
  ) {
    const sub = key.startsWith('mockup/')
      ? `Mockup · ${titleCase(path.basename(key, '.xml').replace(/_/g, ' '))}`
      : titleCase(path.basename(key, '.xml').replace(/_/g, ' '));
    return {
      packId: 'shapes-wireframes',
      category: 'UI Wireframes & Mockups',
      subcategory: sub,
      colorMode: 'theme-tokens',
      defaultFill: null,
      labelPlacement: 'below',
      aspectLocked: false,
    };
  }

  // Remaining Draw.io pure icon libraries (office/*, webicons, weblogos, ios7, gmdl, signs)
  const sub = titleCase(path.basename(key, '.xml').replace(/_/g, ' '));
  const isOffice = key.startsWith('office/');
  const isWebIcon = key === 'weblogos.xml' || key === 'webicons.xml';
  return {
    packId: 'ui-icons',
    category: isOffice
      ? 'Office & Workspace'
      : key.startsWith('signs/')
        ? 'Signs & Symbols'
        : titleCase(key.replace(/\.xml$/, '')),
    subcategory: sub,
    colorMode: isOffice || isWebIcon ? 'brand-fixed' : 'theme-tokens',
    defaultFill: isOffice ? '#2072B8' : isWebIcon ? '#334155' : null,
    labelPlacement: 'below',
    aspectLocked: true,
  };
}

// ---------------------------------------------------------------------------
// 1. Draw.io Stencil AST -> SVG Compiler
// ---------------------------------------------------------------------------

function childrenOf(node) {
  const list = [];
  for (let c = node.firstChild; c != null; c = c.nextSibling) {
    list.push(c);
  }
  return list;
}

function compileDrawioShape(shapeNode, defaultThemeStroke, explicitDefaultFill) {
  const attrs = shapeNode.attrs || {};
  const w = Math.max(4, Number(attrs.w) || 100);
  const h = Math.max(4, Number(attrs.h) || 100);
  const rawName = String(attrs.name || 'Shape').trim();

  // Extract connection constraints
  const ports = [];
  const seenPorts = new Set();
  for (const child of childrenOf(shapeNode)) {
    if (child.nodeName !== 'connections') continue;
    for (const c of childrenOf(child)) {
      if (c.nodeName !== 'constraint') continue;
      const ca = c.attrs || {};
      const px = Math.max(0, Math.min(1, Number(ca.x)));
      const py = Math.max(0, Math.min(1, Number(ca.y)));
      if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
      const sig = `${px.toFixed(2)}:${py.toFixed(2)}`;
      if (seenPorts.has(sig)) continue;
      seenPorts.add(sig);
      ports.push({
        id: slugify(ca.name || `p${ports.length + 1}`) || `p${ports.length + 1}`,
        x: Number(px.toFixed(3)),
        y: Number(py.toFixed(3)),
        side: sideFromNormalized(px, py),
      });
      if (ports.length >= 12) break;
    }
  }

  let bgCommands = [];
  let fgCommands = [];
  for (const child of childrenOf(shapeNode)) {
    if (child.nodeName === 'background') bgCommands = childrenOf(child);
    else if (child.nodeName === 'foreground') fgCommands = childrenOf(child);
  }

  const stack = [];
  let state = {
    fill: explicitDefaultFill
      ? explicitDefaultFill
      : defaultThemeStroke
        ? 'var(--vm-node-fill)'
        : '#ffffff',
    stroke: defaultThemeStroke ? 'var(--vm-node-stroke)' : '#1e293b',
    strokeWidth:
      attrs.strokewidth && attrs.strokewidth !== 'inherit'
        ? Number(attrs.strokewidth) || 1.6
        : 1.8,
    dashed: false,
    alpha: 1,
  };

  const normalizeColor = (col, isStroke) => {
    const low = String(col || '').trim().toLowerCase();
    if (!low || low === 'none') return 'none';
    if (low === 'inherit' || low === 'default') {
      return isStroke
        ? 'var(--vm-node-stroke)'
        : explicitDefaultFill || 'var(--vm-node-fill)';
    }
    if (defaultThemeStroke) {
      if (low === '#000000' || low === '#000' || low === 'black') {
        return 'var(--vm-node-stroke)';
      }
      if (low === '#ffffff' || low === '#fff' || low === 'white') {
        return 'var(--vm-node-fill)';
      }
    }
    return col;
  };

  function convertPrimitives(nodes) {
    const out = [];
    for (const n of nodes) {
      const a = n.attrs || {};
      if (n.nodeName === 'rect') {
        out.push({
          tag: 'rect',
          attrs: {
            x: fmtNum(a.x || 0),
            y: fmtNum(a.y || 0),
            width: fmtNum(a.w || 0),
            height: fmtNum(a.h || 0),
          },
        });
      } else if (n.nodeName === 'roundrect') {
        const arcsize = Number(a.arcsize);
        const rw = Number(a.w) || 0;
        const rh = Number(a.h) || 0;
        const r = Number.isFinite(arcsize)
          ? Math.min(rw, rh) * (arcsize / 100)
          : Math.min(rw, rh) * 0.12;
        out.push({
          tag: 'rect',
          attrs: {
            x: fmtNum(a.x || 0),
            y: fmtNum(a.y || 0),
            width: fmtNum(rw),
            height: fmtNum(rh),
            rx: fmtNum(r),
            ry: fmtNum(r),
          },
        });
      } else if (n.nodeName === 'ellipse') {
        const ex = Number(a.x) || 0;
        const ey = Number(a.y) || 0;
        const ew = Number(a.w) || 0;
        const eh = Number(a.h) || 0;
        out.push({
          tag: 'ellipse',
          attrs: {
            cx: fmtNum(ex + ew / 2),
            cy: fmtNum(ey + eh / 2),
            rx: fmtNum(ew / 2),
            ry: fmtNum(eh / 2),
          },
        });
      } else if (n.nodeName === 'path') {
        const dParts = [];
        for (const op of childrenOf(n)) {
          const oa = op.attrs || {};
          if (op.nodeName === 'move') {
            dParts.push(`M${fmtNum(oa.x)} ${fmtNum(oa.y)}`);
          } else if (op.nodeName === 'line') {
            dParts.push(`L${fmtNum(oa.x)} ${fmtNum(oa.y)}`);
          } else if (op.nodeName === 'curve') {
            dParts.push(
              `C${fmtNum(oa.x1)} ${fmtNum(oa.y1)} ${fmtNum(oa.x2)} ${fmtNum(oa.y2)} ${fmtNum(oa.x3)} ${fmtNum(oa.y3)}`,
            );
          } else if (op.nodeName === 'quad') {
            dParts.push(
              `Q${fmtNum(oa.x1)} ${fmtNum(oa.y1)} ${fmtNum(oa.x2)} ${fmtNum(oa.y2)}`,
            );
          } else if (op.nodeName === 'arc') {
            dParts.push(
              `A${fmtNum(oa.rx)} ${fmtNum(oa.ry)} ${fmtNum(oa['x-axis-rotation'] || 0)} ${oa['large-arc-flag'] || 0} ${oa['sweep-flag'] || 0} ${fmtNum(oa.x)} ${fmtNum(oa.y)}`,
            );
          } else if (op.nodeName === 'close') {
            dParts.push('Z');
          }
        }
        if (dParts.length > 0) {
          out.push({ tag: 'path', attrs: { d: dParts.join('') } });
        }
      }
    }
    return out;
  }

  let pendingPrims = convertPrimitives(bgCommands);
  let hasBackgroundPending = pendingPrims.length > 0;
  const svgElements = [];

  function flushPaint(doFill, doStroke) {
    if (pendingPrims.length === 0) return;
    const fillVal = doFill ? state.fill : 'none';
    const strokeVal = doStroke ? state.stroke : 'none';
    const extraStroke = doStroke
      ? ` stroke-width="${fmtNum(state.strokeWidth)}" stroke-linecap="round" stroke-linejoin="round"${
          state.dashed ? ' stroke-dasharray="4 3"' : ''
        }`
      : '';
    const extraAlpha = state.alpha < 0.999 ? ` opacity="${fmtNum(state.alpha)}"` : '';

    for (const p of pendingPrims) {
      const attrStr = Object.entries(p.attrs)
        .map(([k, v]) => `${k}="${escAttr(v)}"`)
        .join(' ');
      svgElements.push(
        `<${p.tag} ${attrStr} fill="${escAttr(fillVal)}" stroke="${escAttr(strokeVal)}"${extraStroke}${extraAlpha}/>`,
      );
    }
    pendingPrims = [];
    hasBackgroundPending = false;
  }

  for (const node of fgCommands) {
    const a = node.attrs || {};
    switch (node.nodeName) {
      case 'save':
        stack.push({ ...state });
        break;
      case 'restore':
        if (stack.length > 0) state = stack.pop();
        break;
      case 'fillcolor':
        state.fill = normalizeColor(a.color, false);
        break;
      case 'strokecolor':
        state.stroke = normalizeColor(a.color, true);
        break;
      case 'strokewidth':
        if (a.width != null) state.strokeWidth = Number(a.width) || state.strokeWidth;
        break;
      case 'dashed':
        state.dashed = String(a.dashed) === '1' || a.dashed === 'true';
        break;
      case 'alpha':
        if (a.alpha != null) state.alpha = Math.max(0, Math.min(1, Number(a.alpha)));
        break;
      case 'rect':
      case 'roundrect':
      case 'ellipse':
      case 'path':
        if (hasBackgroundPending) {
          pendingPrims = [];
          hasBackgroundPending = false;
        }
        pendingPrims.push(...convertPrimitives([node]));
        break;
      case 'fillstroke':
        flushPaint(true, true);
        break;
      case 'fill':
        flushPaint(true, false);
        break;
      case 'stroke':
        flushPaint(false, true);
        break;
      default:
        break;
    }
  }

  if (svgElements.length === 0 && pendingPrims.length > 0) {
    flushPaint(true, true);
  }

  if (svgElements.length === 0) return null;

  return {
    name: rawName,
    viewBox: `0 0 ${fmtNum(w)} ${fmtNum(h)}`,
    svgBody: svgElements.join(''),
    w,
    h,
    ports: ports.length > 0 ? ports : defaultCardinalPorts(),
  };
}

// ---------------------------------------------------------------------------
// 2. Standalone SVG Sanitizer & ID Scoper (Draw.io img/lib/)
// ---------------------------------------------------------------------------

function sanitizeAndScopeSvg(rawSvg, scopePrefix) {
  let clean = rawSvg
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(['"])[\s\S]*?\1/gi, '')
    .trim();

  const svgOpenMatch = /<svg([^>]*)>/i.exec(clean);
  if (!svgOpenMatch) return null;
  const openAttrs = svgOpenMatch[1];

  let viewBox = '';
  const vbMatch = /viewBox\s*=\s*["']([^"']+)["']/i.exec(openAttrs);
  if (vbMatch) {
    viewBox = vbMatch[1].trim();
  }
  let w = 64;
  let h = 64;
  const wMatch = /\bwidth\s*=\s*["']([0-9.]+)(?:px)?["']/i.exec(openAttrs);
  const hMatch = /\bheight\s*=\s*["']([0-9.]+)(?:px)?["']/i.exec(openAttrs);
  if (viewBox) {
    const parts = viewBox.split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      w = parts[2];
      h = parts[3];
    }
  } else {
    if (wMatch) w = Number(wMatch[1]) || 64;
    if (hMatch) h = Number(hMatch[1]) || 64;
    viewBox = `0 0 ${fmtNum(w)} ${fmtNum(h)}`;
  }

  let inner = clean.slice(svgOpenMatch.index + svgOpenMatch[0].length);
  const closeIdx = inner.lastIndexOf('</svg>');
  if (closeIdx !== -1) inner = inner.slice(0, closeIdx);
  inner = inner.trim();
  if (!inner) return null;

  const ids = new Set();
  for (const m of inner.matchAll(/\bid\s*=\s*["']([^"']+)["']/g)) {
    ids.add(m[1]);
  }
  if (ids.size > 0) {
    for (const origId of ids) {
      const scoped = `${scopePrefix}_${origId}`;
      const escOrig = origId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      inner = inner
        .replace(new RegExp(`\\bid=(["'])${escOrig}\\1`, 'g'), `id="${scoped}"`)
        .replace(new RegExp(`url\\(#${escOrig}\\)`, 'g'), `url(#${scoped})`)
        .replace(new RegExp(`href=(["'])#${escOrig}\\1`, 'g'), `href="#${scoped}"`);
    }
  }

  inner = inner.replace(/>\s+</g, '><').replace(/\s{2,}/g, ' ');
  return { viewBox, svgBody: inner, w, h };
}

// ---------------------------------------------------------------------------
// 3. Excalidraw Item -> Clean Normalized SVG Compiler
// ---------------------------------------------------------------------------

function compileExcalidrawItem(els, fallbackName, routeColorMode) {
  let fdPoints = 0;
  let visibleCount = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  let nonTextNonLineCount = 0;
  let openConnectorOnly = true;

  for (const el of els) {
    if (!el || typeof el !== 'object') continue;
    const t = el.type;
    if (t === 'freedraw') {
      const pts = el.points || [];
      fdPoints += pts.length;
      for (const pt of pts) {
        const px = (el.x || 0) + (pt[0] || 0);
        const py = (el.y || 0) + (pt[1] || 0);
        minX = Math.min(minX, px);
        minY = Math.min(minY, py);
        maxX = Math.max(maxX, px);
        maxY = Math.max(maxY, py);
      }
      openConnectorOnly = false;
      visibleCount += 1;
    } else if (t === 'arrow' || t === 'line') {
      const pts = el.points || [];
      for (const pt of pts) {
        const px = (el.x || 0) + (pt[0] || 0);
        const py = (el.y || 0) + (pt[1] || 0);
        minX = Math.min(minX, px);
        minY = Math.min(minY, py);
        maxX = Math.max(maxX, px);
        maxY = Math.max(maxY, py);
      }
      const isClosed =
        pts.length >= 4 &&
        Math.abs((pts[0][0] || 0) - (pts[pts.length - 1][0] || 0)) < 5 &&
        Math.abs((pts[0][1] || 0) - (pts[pts.length - 1][1] || 0)) < 5;
      if (
        isClosed ||
        pts.length > 4 ||
        (el.backgroundColor && el.backgroundColor !== 'transparent')
      ) {
        openConnectorOnly = false;
      }
      visibleCount += 1;
    } else if (t === 'text') {
      const ex = el.x || 0;
      const ey = el.y || 0;
      const ew = el.width || 24;
      const eh = el.height || 16;
      minX = Math.min(minX, ex);
      minY = Math.min(minY, ey);
      maxX = Math.max(maxX, ex + ew);
      maxY = Math.max(maxY, ey + eh);
    } else {
      nonTextNonLineCount += 1;
      openConnectorOnly = false;
      visibleCount += 1;
      const ex = el.x || 0;
      const ey = el.y || 0;
      const ew = el.width || 0;
      const eh = el.height || 0;
      minX = Math.min(minX, ex, ex + ew);
      minY = Math.min(minY, ey, ey + eh);
      maxX = Math.max(maxX, ex, ex + ew);
      maxY = Math.max(maxY, ey, ey + eh);
    }
  }

  if (fdPoints >= 500) return { skipReason: 'high-freedraw' };
  if (els.length >= 120) return { skipReason: 'giant-item' };
  if (openConnectorOnly && nonTextNonLineCount === 0 && visibleCount <= 3) {
    return { skipReason: 'bare-connector' };
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return { skipReason: 'empty' };
  }

  const pad = 4;
  const rawW = Math.max(8, maxX - minX + pad * 2);
  const rawH = Math.max(8, maxY - minY + pad * 2);
  const ox = minX - pad;
  const oy = minY - pad;

  const isMonochromeStroke = (col) => {
    const low = String(col || '').trim().toLowerCase();
    return (
      low === '#1e1e1e' ||
      low === '#000000' ||
      low === '#000' ||
      low === '#343a40' ||
      low === '#495057'
    );
  };

  const parts = [];
  for (const el of els) {
    if (!el || typeof el !== 'object') continue;
    const t = el.type;
    if (t === 'text') continue;

    const stroke =
      el.strokeColor && el.strokeColor !== 'transparent'
        ? isMonochromeStroke(el.strokeColor) ||
          (routeColorMode === 'theme-tokens' && isPureWhiteColor(el.strokeColor))
          ? 'var(--vm-node-stroke)'
          : el.strokeColor
        : 'none';
    const rawBg = el.backgroundColor;
    const fill =
      rawBg && rawBg !== 'transparent'
        ? routeColorMode === 'theme-tokens' && isPureWhiteColor(rawBg)
          ? 'var(--vm-node-fill)'
          : rawBg
        : 'none';
    const sw = Math.max(1.2, Math.min(4, Number(el.strokeWidth) || 2));
    const dash =
      el.strokeStyle === 'dashed'
        ? ' stroke-dasharray="5 3"'
        : el.strokeStyle === 'dotted'
          ? ' stroke-dasharray="2 3"'
          : '';
    const op =
      typeof el.opacity === 'number' && el.opacity < 100
        ? ` opacity="${fmtNum(el.opacity / 100)}"`
        : '';

    if (t === 'rectangle') {
      const rx = el.roundness
        ? Math.min(Math.abs(el.width || 0), Math.abs(el.height || 0)) * 0.14
        : 0;
      const x = (el.x || 0) - ox + ((el.width || 0) < 0 ? el.width : 0);
      const y = (el.y || 0) - oy + ((el.height || 0) < 0 ? el.height : 0);
      parts.push(
        `<rect x="${fmtNum(x)}" y="${fmtNum(y)}" width="${fmtNum(Math.abs(el.width || 0))}" height="${fmtNum(Math.abs(el.height || 0))}" rx="${fmtNum(rx)}" fill="${escAttr(fill)}" stroke="${escAttr(stroke)}" stroke-width="${fmtNum(sw)}"${dash}${op}/>`,
      );
    } else if (t === 'ellipse') {
      const x = (el.x || 0) - ox + ((el.width || 0) < 0 ? el.width : 0);
      const y = (el.y || 0) - oy + ((el.height || 0) < 0 ? el.height : 0);
      const ew = Math.abs(el.width || 0);
      const eh = Math.abs(el.height || 0);
      parts.push(
        `<ellipse cx="${fmtNum(x + ew / 2)}" cy="${fmtNum(y + eh / 2)}" rx="${fmtNum(ew / 2)}" ry="${fmtNum(eh / 2)}" fill="${escAttr(fill)}" stroke="${escAttr(stroke)}" stroke-width="${fmtNum(sw)}"${dash}${op}/>`,
      );
    } else if (t === 'diamond') {
      const x = (el.x || 0) - ox;
      const y = (el.y || 0) - oy;
      const ew = el.width || 0;
      const eh = el.height || 0;
      const pts = `${fmtNum(x + ew / 2)},${fmtNum(y)} ${fmtNum(x + ew)},${fmtNum(y + eh / 2)} ${fmtNum(x + ew / 2)},${fmtNum(y + eh)} ${fmtNum(x)},${fmtNum(y + eh / 2)}`;
      parts.push(
        `<polygon points="${pts}" fill="${escAttr(fill)}" stroke="${escAttr(stroke)}" stroke-width="${fmtNum(sw)}" stroke-linejoin="round"${dash}${op}/>`,
      );
    } else if (
      (t === 'line' || t === 'arrow' || t === 'freedraw') &&
      Array.isArray(el.points) &&
      el.points.length >= 2
    ) {
      const pts = el.points;
      const bx = (el.x || 0) - ox;
      const by = (el.y || 0) - oy;
      const stride = t === 'freedraw' && pts.length > 90 ? Math.ceil(pts.length / 80) : 1;
      const dOps = [];
      for (let i = 0; i < pts.length; i += stride) {
        const px = bx + (pts[i][0] || 0);
        const py = by + (pts[i][1] || 0);
        dOps.push(`${i === 0 ? 'M' : 'L'}${fmtNum(px)} ${fmtNum(py)}`);
      }
      const last = pts[pts.length - 1];
      if (stride > 1) {
        dOps.push(`L${fmtNum(bx + (last[0] || 0))} ${fmtNum(by + (last[1] || 0))}`);
      }
      const closed =
        t !== 'arrow' &&
        pts.length >= 3 &&
        Math.abs((pts[0][0] || 0) - (last[0] || 0)) < 4 &&
        Math.abs((pts[0][1] || 0) - (last[1] || 0)) < 4;
      if (closed) dOps.push('Z');
      parts.push(
        `<path d="${dOps.join('')}" fill="${closed ? escAttr(fill) : 'none'}" stroke="${escAttr(stroke === 'none' ? 'var(--vm-node-stroke)' : stroke)}" stroke-width="${fmtNum(sw)}" stroke-linecap="round" stroke-linejoin="round"${dash}${op}/>`,
      );
    }
  }

  if (parts.length === 0) return { skipReason: 'empty-svg' };

  return {
    name: fallbackName,
    viewBox: `0 0 ${fmtNum(rawW)} ${fmtNum(rawH)}`,
    svgBody: parts.join(''),
    w: rawW,
    h: rawH,
  };
}

function routeExcalidrawFile(fn) {
  const f = fn.toLowerCase();
  const baseSub = titleCase(fn.replace(/\.excalidrawlib$/, '').replace(/ \(1\)$/, ''));

  // --- Cloud Providers (`aws`, `azure`, `gcp-cloud`) ---
  if (f.includes('microsoft-fabric') || f.includes('azure')) {
    return {
      packId: 'azure',
      category: 'Microsoft Fabric',
      subcategory: 'Microsoft Fabric',
      colorMode: 'brand-fixed',
    };
  }
  if (f.includes('oracle-cloud') || f.includes('google-icons')) {
    return {
      packId: 'gcp-cloud',
      category: 'Cloud Providers',
      subcategory: f.includes('oracle') ? 'Oracle Cloud (OCI)' : 'Google Cloud (Excalidraw)',
      colorMode: 'brand-fixed',
    };
  }

  // --- DevOps, Data Stack & Tech Logos (`devops-data`) ---
  if (
    f.includes('kafka') ||
    f.includes('snowflake') ||
    f.includes('hashicorp') ||
    f.includes('redis') ||
    f.includes('elk') ||
    f.includes('github') ||
    f.includes('dev_ops') ||
    f.includes('it-logos') ||
    f.includes('technology-logos') ||
    f.includes('front-end-tech') ||
    f.includes('atlassian') ||
    f.includes('red-hat') ||
    f.includes('go-icons') ||
    f.includes('dart-and-flutter') ||
    f.includes('html-css-js') ||
    f.includes('databricks') ||
    f.includes('camunda') ||
    f.includes('data-platform') ||
    f.includes('data-sources') ||
    f === 'logos.excalidrawlib' ||
    f.includes('it-tools-logos') ||
    f === 'elixir.excalidrawlib' ||
    f.includes('vmware-architecture') ||
    f.includes('architecture-diagram-components') ||
    f.includes('cryptocurrencies') ||
    f.includes('web3-crypto') ||
    f.includes('systemdesignicons') ||
    f.includes('some-common-cloud-apps') ||
    f.includes('nextflow')
  ) {
    return {
      packId: 'devops-data',
      category: 'DevOps & Tech Stack',
      subcategory: baseSub,
      colorMode: 'brand-fixed',
    };
  }

  // --- Networking, Security & Hardware Icons (`networking`) ---
  if (
    f.includes('fortinet') ||
    f.includes('cyberark') ||
    f.includes('nsx-t') ||
    f.includes('network') ||
    f.includes('home-network') ||
    f.includes('internet-service') ||
    f.includes('racks-and-servers') ||
    f.includes('fibre-network') ||
    f.includes('secure_shell') ||
    f.includes('computer-parts') ||
    f === 'computers.excalidrawlib' ||
    f === 'printers.excalidrawlib' ||
    f === 'gadgets.excalidrawlib' ||
    f.includes('retail-peripherals')
  ) {
    return {
      packId: 'networking',
      category: 'Networking & Security',
      subcategory: baseSub,
      colorMode: 'brand-fixed',
    };
  }

  // --- Extended Shape Categories (`shapes-*`) ---
  if (
    f.includes('basic-shapes') ||
    f.includes('polygons') ||
    f.includes('stars') ||
    f.includes('banners') ||
    f.includes('bubbles') ||
    f.includes('checkmarks') ||
    f.includes('clouds') ||
    f.includes('3d-shapes') ||
    f.includes('an-adjustable-arrow')
  ) {
    return {
      packId: 'shapes-basic',
      category: baseSub,
      subcategory: baseSub,
      colorMode: 'theme-tokens',
    };
  }
  if (f.includes('flow-chart-symbols')) {
    return {
      packId: 'shapes-flowchart',
      category: 'Flowchart',
      subcategory: 'Excalidraw Flowchart',
      colorMode: 'theme-tokens',
    };
  }
  if (f.includes('db-eng') || f.includes('data-vault')) {
    return {
      packId: 'shapes-erd',
      category: baseSub,
      subcategory: baseSub,
      colorMode: 'theme-tokens',
    };
  }
  if (
    f.includes('c4-architecture') ||
    f.includes('hexagonal-architecture') ||
    f.includes('cloud-design-patterns') ||
    f.includes('system-design') ||
    f.includes('software-architecture') ||
    f === 'architecture.excalidrawlib' ||
    f.includes('basic-system-design') ||
    f.includes('systems-design-components') ||
    f.includes('domain-driven-design') ||
    f.includes('event-storming') ||
    f.includes('team-topologies') ||
    f.includes('wardley') ||
    f.includes('drwnio')
  ) {
    return {
      packId: 'shapes-architecture',
      category: baseSub,
      subcategory: baseSub,
      colorMode: 'theme-tokens',
    };
  }
  if (
    f.includes('data-flow') ||
    f.includes('data-processing') ||
    f.includes('information-architecture') ||
    f.includes('organization-chart')
  ) {
    return {
      packId: 'shapes-dfd',
      category: baseSub,
      subcategory: baseSub,
      colorMode: 'theme-tokens',
    };
  }
  if (f.includes('uml-component-diagram')) {
    return {
      packId: 'shapes-uml-structural',
      category: '3. Component Diagram',
      subcategory: '3. Component Diagram',
      colorMode: 'theme-tokens',
    };
  }
  if (f.includes('uml-deployment-diagram')) {
    return {
      packId: 'shapes-uml-structural',
      category: '4. Deployment Diagram',
      subcategory: '4. Deployment Diagram',
      colorMode: 'theme-tokens',
    };
  }
  if (f.includes('uml-er-library')) {
    return {
      packId: 'shapes-uml-structural',
      category: baseSub,
      subcategory: baseSub,
      colorMode: 'theme-tokens',
    };
  }
  if (f.includes('uml-library-activity-diagram')) {
    return {
      packId: 'shapes-uml-behavioral',
      category: '9. Activity Diagram',
      subcategory: '9. Activity Diagram',
      colorMode: 'theme-tokens',
    };
  }
  if (
    f.includes('uml-') ||
    f.includes('stick-figures') ||
    f.includes('stick-people')
  ) {
    return {
      packId: 'shapes-uml-behavioral',
      category: baseSub,
      subcategory: baseSub,
      colorMode: 'theme-tokens',
    };
  }
  if (
    f.includes('algorithms-and-data-structures') ||
    f.includes('deep-learning') ||
    f.includes('collective-operation') ||
    f.includes('types-and-values-in-javascript') ||
    f.includes('code-essentials') ||
    f.includes('math-teacher-library') ||
    f.includes('digital-signal-processing') ||
    f.includes('data-science') ||
    f.includes('ds-visualizations') ||
    f === 'gantt.excalidrawlib' ||
    f.includes('coordinates') ||
    f.includes('mathematical-symbols') ||
    f.includes('3d-coordinate-systems-graphs')
  ) {
    return {
      packId: 'shapes-cs-math',
      category: baseSub,
      subcategory: baseSub,
      colorMode: 'theme-tokens',
    };
  }
  if (
    f.includes('wirefram') ||
    f.includes('ui-kit') ||
    f.includes('ecommerce-mobile') ||
    f.includes('forms') ||
    f.includes('web-kit') ||
    f.includes('webpage') ||
    f.includes('apple-devices') ||
    f.includes('android') ||
    f.includes('mobile-kit') ||
    f.includes('chart') ||
    f.includes('data-viz') ||
    f.includes('graphs') ||
    f.includes('post-it') ||
    f.includes('sticky') ||
    f.includes('screen-resolutions') ||
    f.includes('desktop-resolutions') ||
    f.includes('html-input') ||
    f.includes('dropdowns') ||
    f.includes('presentation-') ||
    f.includes('awesome-slides') ||
    f.includes('customer-journey') ||
    f.includes('canvases')
  ) {
    return {
      packId: 'shapes-wireframes',
      category: baseSub,
      subcategory: baseSub,
      colorMode: 'theme-tokens',
    };
  }
  if (
    f.includes('enterprise-integration-patterns') ||
    f.includes('archimate') ||
    f === 'mq.excalidrawlib' ||
    f.includes('risk-based-test-strategy') ||
    f.includes('domainstorytelling') ||
    f.includes('macroeconomics')
  ) {
    return {
      packId: 'shapes-enterprise',
      category: baseSub,
      subcategory: baseSub,
      colorMode: 'theme-tokens',
    };
  }
  if (
    f.includes('circuit') ||
    f.includes('schematic') ||
    f.includes('electrical') ||
    f.includes('organic-chemistry') ||
    f.includes('chemistry') ||
    f.includes('pid') ||
    f.includes('piping-and-instrumentation') ||
    f === 'micro.excalidrawlib'
  ) {
    return {
      packId: 'shapes-engineering',
      category: baseSub,
      subcategory: baseSub,
      colorMode: 'theme-tokens',
    };
  }

  // --- Pure Pictogram & App Icons (`ui-icons`) ---
  if (
    f.includes('microsoft-365') ||
    f.includes('microsoft-apps') ||
    f.includes('it-icons') ||
    f.includes('system-icons') ||
    f.includes('awesome-icons') ||
    f.includes('artem-s-icons') ||
    f.includes('comms-platform') ||
    f.includes('fair-web') ||
    f.includes('traffic-signs') ||
    f === 'clocks.excalidrawlib' ||
    f.includes('office-items') ||
    f.includes('music-instruments') ||
    f.includes('music-notation') ||
    f.includes('astronomical') ||
    f.includes('pathology') ||
    f === 'medicine.excalidrawlib' ||
    f === 'biology.excalidrawlib' ||
    f.includes('icons')
  ) {
    return {
      packId: 'ui-icons',
      category: 'Pictograms & App Icons',
      subcategory: baseSub,
      colorMode: 'theme-tokens',
    };
  }

  return {
    packId: 'shapes-enterprise',
    category: baseSub,
    subcategory: baseSub,
    colorMode: 'theme-tokens',
  };
}

// ---------------------------------------------------------------------------
// Main Compilation Runner
// ---------------------------------------------------------------------------

function main() {
  if (!fs.existsSync(SOURCE_ROOT)) {
    throw new Error(`Source diagram directory not found: ${SOURCE_ROOT}`);
  }

  fs.rmSync(OUT_ROOT, { recursive: true, force: true });
  fs.mkdirSync(OUT_PACKS_DIR, { recursive: true });

  const awsMeta = extractAws4PaletteMetadata();

  const packs = {};
  for (const meta of PACK_METADATA) {
    packs[meta.id] = {};
  }
  const usedIds = new Set();
  const seenNameInPack = new Map();
  const stats = {
    drawioStencils: 0,
    drawioSvgs: 0,
    excaliItems: 0,
    skippedExcali: {
      'high-freedraw': 0,
      'giant-item': 0,
      'bare-connector': 0,
      empty: 0,
    },
  };

  function allocateId(preferredId) {
    let candidate = preferredId;
    let suffix = 2;
    while (usedIds.has(candidate)) {
      candidate = `${preferredId}_${suffix}`;
      suffix += 1;
    }
    usedIds.add(candidate);
    return candidate;
  }

  function addCompiledShape(packId, shape) {
    const cleaned = stripWhiteBgAndNormalizeContrast(
      shape.svgBody,
      shape.viewBox,
      shape.colorMode,
    );
    if (!cleaned.svgBody.trim()) return false;
    shape.svgBody = cleaned.svgBody;
    shape.colorMode = cleaned.colorMode;

    const dupKey = `${packId}:${shape.subcategory}:${shape.name.toLowerCase()}`;
    const prevCount = seenNameInPack.get(dupKey) || 0;
    if (prevCount >= 1) {
      return false;
    }
    seenNameInPack.set(dupKey, prevCount + 1);
    packs[packId][shape.id] = shape;
    return true;
  }

  // -------------------------------------------------------------------------
  // Pass A: Draw.io stencils.min.js
  // -------------------------------------------------------------------------
  const stencilsPath = path.join(DRAWIO_WEBAPP, 'js', 'stencils.min.js');
  const stencilsSrc = fs.readFileSync(stencilsPath, 'utf8');
  const packKeys = [...stencilsSrc.matchAll(/f\['([^']+\.xml)'\]\s*=/g)].map(
    (m) => m[1],
  );

  const sandbox = {
    STENCIL_PATH: 'stencils',
    mxStencilRegistry: { loadStencil: () => null },
    pako: {
      inflateRaw: (a) => new Uint8Array(zlib.inflateRawSync(Buffer.from(a))),
    },
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    TextDecoder,
    Uint8Array,
    DataView,
    Map,
    Object,
    String,
    window: { setTimeout },
    console,
  };
  vm.runInNewContext(stencilsSrc, sandbox);

  for (const key of packKeys) {
    if (
      DRAWIO_SKIP_PREFIXES.some(
        (prefix) => key === prefix || key.startsWith(prefix),
      )
    ) {
      continue;
    }
    const doc = sandbox.mxStencilRegistry.loadStencil(`stencils/${key}`);
    const root = doc && doc.documentElement;
    if (!root) continue;

    const shapes = root.getElementsByTagName('shape');
    const packSlug = slugify(key.replace(/\.xml$/, ''));
    for (const s of shapes) {
      const rawName = String(s.attrs?.name || 'Shape').trim();
      const route = routeDrawioStencilPack(key, rawName, awsMeta);
      const compiled = compileDrawioShape(
        s,
        route.colorMode === 'theme-tokens',
        route.defaultFill,
      );
      if (!compiled) continue;
      const dims = computeScaledDimensions(
        compiled.w,
        compiled.h,
        route.colorMode === 'brand-fixed' ? 76 : 110,
        route.colorMode === 'brand-fixed' ? 52 : 56,
      );
      const id = allocateId(
        `drawio.${packSlug}.${slugify(compiled.name) || 'shape'}`,
      );
      const ok = addCompiledShape(route.packId, {
        id,
        name: titleCase(compiled.name),
        category: route.category,
        subcategory: route.subcategory,
        tags: inferTags(compiled.name, route.category, route.subcategory),
        source: 'drawio',
        defaultWidth: dims.width,
        defaultHeight: dims.height,
        aspectLocked: route.aspectLocked,
        resizable: true,
        labelPlacement: route.labelPlacement,
        renderKind: 'stencil-svg',
        viewBox: compiled.viewBox,
        svgBody: compiled.svgBody,
        colorMode: route.colorMode,
        ports: compiled.ports,
        legacyShape: route.packId === 'database-erd' ? 'database' : 'process',
        excalidrawHint: 'rectangle',
      });
      if (ok) stats.drawioStencils += 1;
    }
  }

  // -------------------------------------------------------------------------
  // Pass B: Draw.io Modern SVG Libraries (img/lib)
  // -------------------------------------------------------------------------
  const SVG_LIB_ROUTES = [
    { dir: 'azure2', packId: 'azure', category: 'Microsoft Azure', colorMode: 'brand-fixed' },
    { dir: 'ibm', packId: 'gcp-cloud', category: 'IBM Cloud', colorMode: 'brand-fixed' },
    { dir: 'sap', packId: 'gcp-cloud', category: 'SAP Architecture', colorMode: 'brand-fixed' },
    { dir: 'dynamics365', packId: 'gcp-cloud', category: 'Microsoft Dynamics 365', colorMode: 'brand-fixed' },
    { dir: 'active_directory', packId: 'networking', category: 'Active Directory', colorMode: 'brand-fixed' },
    { dir: 'allied_telesis', packId: 'networking', category: 'Allied Telesis Hardware', colorMode: 'brand-fixed' },
    { dir: 'cumulus', packId: 'networking', category: 'Cumulus Linux', colorMode: 'brand-fixed' },
  ];

  let svgIdx = 0;
  for (const cfg of SVG_LIB_ROUTES) {
    const baseDir = path.join(DRAWIO_WEBAPP, 'img', 'lib', cfg.dir);
    if (!fs.existsSync(baseDir)) continue;
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.name.toLowerCase().endsWith('.svg')) {
          svgIdx += 1;
          const raw = fs.readFileSync(full, 'utf8');
          const parsed = sanitizeAndScopeSvg(raw, `vm_${svgIdx}`);
          if (!parsed) continue;
          const relSub = path.relative(baseDir, dir);
          const subLabel = relSub
            ? `${cfg.category} · ${titleCase(relSub)}`
            : cfg.category;
          const rawTitle = entry.name
            .replace(/\.svg$/i, '')
            .replace(/^[0-9]+-icon-service-/i, '');
          const name = titleCase(rawTitle);
          const dims = computeScaledDimensions(parsed.w, parsed.h, 76, 52);
          const id = allocateId(
            `drawio.${cfg.dir}.${slugify(rawTitle) || svgIdx}`,
          );
          const ok = addCompiledShape(cfg.packId, {
            id,
            name,
            category: cfg.category,
            subcategory: subLabel,
            tags: inferTags(name, cfg.category, subLabel),
            source: 'drawio',
            defaultWidth: dims.width,
            defaultHeight: dims.height,
            aspectLocked: true,
            resizable: true,
            labelPlacement: 'below',
            renderKind: 'stencil-svg',
            viewBox: parsed.viewBox,
            svgBody: parsed.svgBody,
            colorMode: cfg.colorMode,
            ports: defaultCardinalPorts(),
            legacyShape: 'process',
            excalidrawHint: 'rectangle',
          });
          if (ok) stats.drawioSvgs += 1;
        }
      }
    };
    walk(baseDir);
  }

  // -------------------------------------------------------------------------
  // Pass C: Curated Excalidraw Libraries (excali diagram/*.excalidrawlib)
  // -------------------------------------------------------------------------
  const exFiles = fs
    .readdirSync(EXCALI_DIR)
    .filter((f) => f.endsWith('.excalidrawlib'))
    .sort();
  for (const fn of exFiles) {
    if (EXCALI_DECORATIVE_OR_SKIP.has(fn)) continue;
    const raw = fs.readFileSync(path.join(EXCALI_DIR, fn), 'utf8');
    let json;
    try {
      json = JSON.parse(raw);
    } catch {
      continue;
    }
    const items = Array.isArray(json.libraryItems)
      ? json.libraryItems
      : Array.isArray(json.library)
        ? json.library.map((els, i) => ({
            name: `${fn.replace(/\.excalidrawlib$/, '')}_${i + 1}`,
            elements: els,
          }))
        : [];

    const fileRoute = routeExcalidrawFile(fn);
    const fileSlug = slugify(fn.replace(/\.excalidrawlib$/, ''));

    items.forEach((item, idx) => {
      const els = Array.isArray(item) ? item : item?.elements;
      if (!Array.isArray(els) || els.length === 0) return;

      let label = typeof item?.name === 'string' ? item.name.trim() : '';
      if (!label) {
        const textNode = els.find(
          (e) => e && e.type === 'text' && typeof e.text === 'string' && e.text.trim(),
        );
        label = textNode
          ? textNode.text.trim().split('\n')[0].slice(0, 48)
          : `${fileRoute.subcategory} ${idx + 1}`;
      }

      const isMisplacedLifeline =
        fn.toLowerCase().includes('it-icons') && label.toLowerCase().includes('lifeline');
      const route = isMisplacedLifeline
        ? {
            packId: 'shapes-uml-behavioral',
            category: '11. Sequence Diagram',
            subcategory: '11. Sequence Diagram',
            colorMode: 'theme-tokens',
          }
        : fileRoute;

      const compiled = compileExcalidrawItem(els, label, route.colorMode);
      if (compiled.skipReason) {
        stats.skippedExcali[compiled.skipReason] =
          (stats.skippedExcali[compiled.skipReason] || 0) + 1;
        return;
      }

      const dims = computeScaledDimensions(
        compiled.w,
        compiled.h,
        route.colorMode === 'brand-fixed' ? 84 : 112,
        52,
      );
      const id = allocateId(`excali.${fileSlug}.${slugify(label) || idx + 1}`);
      const ok = addCompiledShape(route.packId, {
        id,
        name: titleCase(label),
        category: route.category,
        subcategory: route.subcategory,
        tags: inferTags(label, route.category, route.subcategory),
        source: 'excalidraw',
        defaultWidth: dims.width,
        defaultHeight: dims.height,
        aspectLocked: true,
        resizable: true,
        labelPlacement: 'below',
        renderKind: 'excali-vec',
        viewBox: compiled.viewBox,
        svgBody: compiled.svgBody,
        colorMode: route.colorMode,
        ports: defaultCardinalPorts(),
        legacyShape: route.packId === 'database-erd' ? 'database' : 'process',
        excalidrawHint: 'rectangle',
      });
      if (ok) stats.excaliItems += 1;
    });
  }

  // -------------------------------------------------------------------------
  // Write Shards, Manifest, Compact Search Index & Integrity Audit
  // -------------------------------------------------------------------------
  const manifest = [];
  const searchIndex = [];
  let totalShapes = 0;
  let totalBytes = 0;
  let whiteOnlyBrand = 0;
  let darkOnlyBrand = 0;
  let fullBleedWhiteRects = 0;

  for (const meta of PACK_METADATA) {
    const entries = packs[meta.id];
    const keys = Object.keys(entries);
    const outFile = path.join(OUT_PACKS_DIR, `${meta.id}.json`);
    const payloadStr = JSON.stringify(entries);
    fs.writeFileSync(outFile, payloadStr, 'utf8');
    const sizeKb = Math.round(Buffer.byteLength(payloadStr, 'utf8') / 1024);
    totalBytes += Buffer.byteLength(payloadStr, 'utf8');
    totalShapes += keys.length;

    manifest.push({
      ...meta,
      count: keys.length,
      sizeKb,
      file: `/diagram-packs/packs/${meta.id}.json`,
    });

    for (const id of keys) {
      const s = entries[id];
      searchIndex.push([
        s.id,
        s.name,
        meta.id,
        s.category,
        s.subcategory || '',
        s.tags,
        meta.kind === 'shape' ? 's' : 'i',
      ]);

      // Audit checks
      const svg = s.svgBody || '';
      const vb = (s.viewBox || '0 0 100 100').split(/\s+/).map(Number);
      const vw = vb[2] || 100;
      const vh = vb[3] || 100;
      for (const rm of svg.matchAll(/<rect\b([^>]*?)\s*\/>/gi)) {
        const a = rm[1];
        const fM = /\bfill\s*=\s*["']([^"']+)["']/i.exec(a);
        const wM = /\bwidth\s*=\s*["']([0-9.]+)["']/i.exec(a);
        const hM = /\bheight\s*=\s*["']([0-9.]+)["']/i.exec(a);
        if (
          fM &&
          isPureWhiteColor(fM[1]) &&
          Number(wM?.[1] || 0) >= vw * 0.85 &&
          Number(hM?.[1] || 0) >= vh * 0.85
        ) {
          fullBleedWhiteRects += 1;
        }
      }

      if (s.colorMode === 'brand-fixed' && !/Gradient/i.test(svg)) {
        const colors = [...svg.matchAll(/(?:fill|stroke)="([^"]+)"/gi)]
          .map((m) => m[1].toLowerCase())
          .filter((c) => c !== 'none' && !c.startsWith('url('));
        if (colors.length > 0 && colors.every((c) => isPureWhiteColor(c))) {
          whiteOnlyBrand += 1;
        }
        if (colors.length > 0 && colors.every((c) => isNearBlackColor(c))) {
          darkOnlyBrand += 1;
        }
      }
    }
  }

  const manifestStr = JSON.stringify(manifest, null, 2);
  const searchStr = JSON.stringify(searchIndex);
  fs.writeFileSync(path.join(OUT_ROOT, 'manifest.json'), manifestStr, 'utf8');
  fs.writeFileSync(path.join(OUT_ROOT, 'search-index.json'), searchStr, 'utf8');

  console.log('=== VoxMind Diagram Packs Compiled ===');
  console.log(
    `Total compiled shapes: ${totalShapes} (${(totalBytes / 1048576).toFixed(2)} MB across ${manifest.length} JSON shards)`,
  );
  console.log(
    `Search index size    : ${(Buffer.byteLength(searchStr, 'utf8') / 1024).toFixed(1)} KB (${searchIndex.length} entries)`,
  );
  console.log(
    `Breakdown            : drawioStencils=${stats.drawioStencils}, drawioSvgs=${stats.drawioSvgs}, excaliItems=${stats.excaliItems}`,
  );
  console.log(
    `Audit                : whiteOnlyBrand=${whiteOnlyBrand}, darkOnlyBrand=${darkOnlyBrand}, fullBleedWhiteRects=${fullBleedWhiteRects}`,
  );
  for (const m of manifest) {
    console.log(
      `  - ${m.id.padEnd(16)} | ${String(m.count).padStart(4)} shapes | ${String(m.sizeKb).padStart(5)} KB | ${m.label}`,
    );
  }

  if (whiteOnlyBrand > 0 || darkOnlyBrand > 0 || fullBleedWhiteRects > 0) {
    throw new Error(
      `SVG Contrast Audit failed: whiteOnlyBrand=${whiteOnlyBrand}, darkOnlyBrand=${darkOnlyBrand}, fullBleedWhiteRects=${fullBleedWhiteRects}`,
    );
  }
}

main();
