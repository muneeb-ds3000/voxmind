import type { DiagramNodeShape } from '../api/endpoints';
import {
  BPMN_SHAPES,
  C4_SHAPES,
  CARDINAL_PORTS,
  DFD_SHAPES,
  ERD_SHAPES,
  FLOWCHART_SHAPES,
} from './shapeCatalogCore';
import {
  ENTERPRISE_SHAPES,
  NETWORK_SHAPES,
  WIREFRAME_SHAPES,
} from './shapeCatalogTech';
import {
  UML_BEHAVIORAL_SHAPES,
  UML_STRUCTURAL_SHAPES,
} from './shapeCatalogUml';
import type { DiagramShapeDefinition } from './types';

export { CARDINAL_PORTS };

export const CORE_CATEGORIES = [
  'Flowchart (ISO 5807)',
  'ERD / Database Schema',
  'BPMN 2.0',
  'C4 Model',
  'Data Flow Diagrams (DFD)',
  'UML 2.5 — Structural',
  'UML 2.5 — Behavioral',
  'Network, Cloud & Infrastructure',
  'UI Wireframes & Mockups',
  'Enterprise & Systems (ArchiMate, SysML, EIP)',
] as const;

export type CoreCategory = (typeof CORE_CATEGORIES)[number];

/**
 * Authoritative built-in diagramming Shapes (10 structured notation groups)
 * strictly separated from the 8 compiled Icon & Stencil packs.
 */
export const CORE_SHAPES: DiagramShapeDefinition[] = [
  ...FLOWCHART_SHAPES,
  ...ERD_SHAPES,
  ...BPMN_SHAPES,
  ...C4_SHAPES,
  ...DFD_SHAPES,
  ...UML_STRUCTURAL_SHAPES,
  ...UML_BEHAVIORAL_SHAPES,
  ...NETWORK_SHAPES,
  ...WIREFRAME_SHAPES,
  ...ENTERPRISE_SHAPES,
];

/**
 * Built-in canvas primitive definitions (Text, Image, Frame, Freehand Sketch, Custom Ink SVG).
 * Registered in CORE_SHAPE_MAP for node/format resolution while kept out of the 10 taxonomy categories.
 */
export const CANVAS_TOOL_SHAPES: DiagramShapeDefinition[] = [
  {
    id: 'core.text',
    name: 'Text Box',
    category: 'Canvas Tools',
    subcategory: 'Annotations',
    tags: 'text label annotation note',
    source: 'drawio',
    defaultWidth: 180,
    defaultHeight: 44,
    resizable: true,
    labelPlacement: 'inside',
    cardKind: 'text',
    renderKind: 'parametric',
    colorMode: 'theme-tokens',
    ports: CARDINAL_PORTS,
    legacyShape: 'note',
  },
  {
    id: 'core.image',
    name: 'Image',
    category: 'Canvas Tools',
    subcategory: 'Media',
    tags: 'image picture screenshot photo png svg',
    source: 'drawio',
    defaultWidth: 260,
    defaultHeight: 180,
    aspectLocked: true,
    resizable: true,
    labelPlacement: 'below',
    cardKind: 'image',
    renderKind: 'parametric',
    colorMode: 'brand-fixed',
    ports: CARDINAL_PORTS,
    legacyShape: 'process',
  },
  {
    id: 'core.frame',
    name: 'Frame',
    category: 'Canvas Tools',
    subcategory: 'Containers',
    tags: 'frame group container boundary section',
    source: 'excalidraw',
    defaultWidth: 380,
    defaultHeight: 260,
    isContainer: true,
    resizable: true,
    labelPlacement: 'header',
    cardKind: 'frame',
    renderKind: 'parametric',
    colorMode: 'theme-tokens',
    ports: CARDINAL_PORTS,
    legacyShape: 'process',
  },
  {
    id: 'core.freehand',
    name: 'Freehand Sketch',
    category: 'Canvas Tools',
    subcategory: 'Drawing',
    tags: 'draw pen sketch freehand ink',
    source: 'excalidraw',
    defaultWidth: 160,
    defaultHeight: 120,
    resizable: true,
    labelPlacement: 'none',
    cardKind: 'freehand',
    renderKind: 'parametric',
    colorMode: 'theme-tokens',
    ports: [],
    legacyShape: 'note',
  },
  {
    id: 'core.custom_svg',
    name: 'Custom Ink Shape',
    category: 'Canvas Tools',
    subcategory: 'Custom Shapes',
    tags: 'custom ink beautified vector shape',
    source: 'drawio',
    defaultWidth: 150,
    defaultHeight: 116,
    resizable: true,
    labelPlacement: 'below',
    cardKind: 'custom-svg',
    renderKind: 'parametric',
    colorMode: 'theme-tokens',
    ports: CARDINAL_PORTS,
    legacyShape: 'process',
  },
];

export const CORE_SHAPE_MAP = new Map<string, DiagramShapeDefinition>(
  CORE_SHAPES.map((s) => [s.id, s]),
);

export const CANVAS_TOOL_SHAPE_MAP = new Map<string, DiagramShapeDefinition>(
  CANVAS_TOOL_SHAPES.map((s) => [s.id, s]),
);

/**
 * Backward-compatible alias map resolving earlier VoxMind shape IDs onto
 * the authoritative 10-category Shapes or compiled Extended Stencil icons.
 */
export const RETIRED_SHAPE_ALIASES: Record<string, string> = {
  // Phase 4 lean primitives -> canonical Flowchart / ERD / Network / UML
  'basic.rect': 'flowchart.process',
  'basic.rounded': 'flowchart.process',
  'basic.pill': 'flowchart.terminator',
  'basic.circle': 'flowchart.on_page',
  'basic.diamond': 'flowchart.decision',
  'basic.hexagon': 'flowchart.preparation',
  'basic.parallelogram': 'flowchart.io',
  'basic.triangle': 'drawio.flowchart.extract_or_measurement',
  'basic.cloud': 'net.cloud',
  'basic.sticky_note': 'uml.note',
  'basic.double_circle': 'uml.activity_final',
  'basic.pentagon': 'flowchart.off_page',

  // Flowchart Phase 3 IDs
  'flowchart.loop_limit': 'flowchart.loop_start',
  'flowchart.collate': 'drawio.flowchart.collate',

  // Database Phase 3 IDs -> ERD / DFD / Flowchart / EIP
  'db.lined_cylinder': 'erd.database',
  'db.horizontal_cylinder': 'flowchart.direct_storage',
  'db.datastore': 'dfd.datastore_gs',
  'db.bucket': 'excali.data_platform.s3_bucket',
  'db.document_db': 'flowchart.stored_data',
  'db.key_value': 'drawio.office_databases.database_mini_1',
  'db.graph_db': 'drawio.office_databases.database_cube',
  'db.columnar_db': 'drawio.office_databases.database_partition_3',
  'db.data_warehouse': 'drawio.office_databases.database_availability_group',
  'db.queue': 'eip.channel',
  'erd.relationship': 'erd.relationship',
  'erd.weak_relationship': 'erd.identifying_relationship',

  // BPMN Phase 3 aliases
  'bpmn.message_event': 'bpmn.start_message',
  'bpmn.timer_event': 'bpmn.start_timer',
  'bpmn.gateway_exclusive': 'bpmn.gateway_xor',
  'bpmn.gateway_parallel': 'bpmn.gateway_and',
  'bpmn.gateway_inclusive': 'bpmn.gateway_or',

  // UML Phase 3 aliases
  'uml.lollipop': 'uml.provided_interface',
  'uml.business_actor': 'archi.actor',
  'uml.initial_state': 'uml.initial_node',
  'uml.final_state': 'uml.activity_final',
  'uml.fork_join': 'uml.fork_join_h',
  'uml.swimlane': 'uml.activity_partition',

  // Architecture / C4 / CS Phase 3 aliases
  'arch.person': 'c4.person',
  'arch.system': 'c4.system',
  'arch.container': 'c4.container',
  'arch.microservice': 'flowchart.preparation',
  'arch.browser': 'ui.browser',
  'arch.console': 'excali.basic_system_design.mediaservice',
  'arch.api_gateway': 'excali.basic_system_design.apigateway',
  'arch.load_balancer': 'net.load_balancer',
  'arch.server': 'net.server_tower',
  'arch.firewall': 'net.firewall',
  'cs.array': 'flowchart.process',
  'cs.linked_node': 'flowchart.process',
  'cs.tree_node': 'flowchart.on_page',
  'cs.stack': 'flowchart.process',
  'cs.neural_layer': 'flowchart.process',
  'cs.ai_agent': 'flowchart.preparation',
  'cs.vector_store': 'db.cylinder',
  'cs.folder': 'drawio.aws4.folder',
};

/** Resolve legacy 6-shape names (from older saved diagrams) to canonical IDs. */
export function legacyShapeToCoreId(legacy?: DiagramNodeShape | string | null): string {
  switch (legacy) {
    case 'database':
      return 'db.cylinder';
    case 'decision':
      return 'flowchart.decision';
    case 'terminal':
      return 'flowchart.terminator';
    case 'class':
      return 'uml.class';
    case 'note':
      return 'uml.note';
    case 'process':
    default:
      return 'flowchart.process';
  }
}
