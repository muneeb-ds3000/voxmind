'use client';

/**
 * Pure parametric React SVG silhouettes for all 92 built-in core diagram shapes.
 * Uses `preserveAspectRatio="none"` with `vectorEffect="non-scaling-stroke"` on
 * stretchable box shapes so labels/compartments resize cleanly without stroke warp.
 */

interface ParametricShapeSvgProps {
  shapeId: string;
  fill: string;
  stroke: string;
  headerFill: string;
  className?: string;
}

export function ParametricShapeSvg({
  shapeId,
  fill,
  stroke,
  headerFill,
  className = 'h-full w-full',
}: ParametricShapeSvgProps) {
  const ve = 'non-scaling-stroke' as const;
  const common = {
    stroke,
    strokeWidth: 2,
    vectorEffect: ve,
    strokeLinejoin: 'round' as const,
    strokeLinecap: 'round' as const,
  };

  switch (shapeId) {
    // =========================================================================
    // Database, Storage & ERD (16 distinct silhouettes)
    // =========================================================================
    case 'db.cylinder':
    case 'cs.vector_store':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className={className} aria-hidden="true">
          <path
            d="M4 16 C4 7, 96 7, 96 16 L96 84 C96 93, 4 93, 4 84 Z"
            fill={fill}
            {...common}
          />
          <ellipse cx="50" cy="16" rx="46" ry="9" fill={headerFill} {...common} />
          {shapeId === 'cs.vector_store' && (
            <>
              <circle cx="34" cy="54" r="4" fill={stroke} stroke="none" />
              <circle cx="64" cy="46" r="4" fill={stroke} stroke="none" />
              <circle cx="54" cy="70" r="4" fill={stroke} stroke="none" />
              <path d="M34 54 L64 46 L54 70 Z" fill="none" stroke={stroke} strokeWidth="1.2" opacity="0.6" vectorEffect={ve} />
            </>
          )}
        </svg>
      );

    case 'db.lined_cylinder':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className={className} aria-hidden="true">
          <path d="M4 16 C4 7, 96 7, 96 16 L96 84 C96 93, 4 93, 4 84 Z" fill={fill} {...common} />
          <ellipse cx="50" cy="16" rx="46" ry="9" fill={headerFill} {...common} />
          <path d="M4 28 C4 36, 96 36, 96 28" fill="none" {...common} />
          <path d="M4 40 C4 48, 96 48, 96 40" fill="none" {...common} />
        </svg>
      );

    case 'db.horizontal_cylinder':
      return (
        <svg viewBox="0 0 120 80" preserveAspectRatio="none" className={className} aria-hidden="true">
          <path d="M16 4 L104 4 C114 4, 114 76, 104 76 L16 76 C6 76, 6 4, 16 4 Z" fill={fill} {...common} />
          <ellipse cx="16" cy="40" rx="10" ry="36" fill={headerFill} {...common} />
          <path d="M92 4 C102 4, 102 76, 92 76" fill="none" {...common} />
        </svg>
      );

    case 'db.datastore':
      return (
        <svg viewBox="0 0 100 60" preserveAspectRatio="none" className={className} aria-hidden="true">
          <rect x="2" y="4" width="96" height="52" fill={fill} stroke="none" />
          <line x1="2" y1="4" x2="98" y2="4" {...common} />
          <line x1="2" y1="56" x2="98" y2="56" {...common} />
          <line x1="16" y1="4" x2="16" y2="56" {...common} />
        </svg>
      );

    case 'db.bucket':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className={className} aria-hidden="true">
          <path d="M8 18 L18 88 C22 95, 78 95, 82 88 L92 18 Z" fill={fill} {...common} />
          <ellipse cx="50" cy="18" rx="42" ry="9" fill={headerFill} {...common} />
          <path d="M22 14 C32 3, 68 3, 78 14" fill="none" {...common} />
        </svg>
      );

    case 'db.document_db':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className={className} aria-hidden="true">
          <path d="M4 16 C4 7, 96 7, 96 16 L96 84 C96 93, 4 93, 4 84 Z" fill={fill} {...common} />
          <ellipse cx="50" cy="16" rx="46" ry="9" fill={headerFill} {...common} />
          <rect x="26" y="40" width="48" height="36" rx="4" fill={headerFill} opacity="0.65" stroke={stroke} strokeWidth="1.4" vectorEffect={ve} />
          <line x1="34" y1="52" x2="66" y2="52" stroke={stroke} strokeWidth="1.5" vectorEffect={ve} />
          <line x1="34" y1="64" x2="58" y2="64" stroke={stroke} strokeWidth="1.5" vectorEffect={ve} />
        </svg>
      );

    case 'db.key_value':
      return (
        <svg viewBox="0 0 100 90" preserveAspectRatio="none" className={className} aria-hidden="true">
          <rect x="4" y="6" width="92" height="24" rx="5" fill={headerFill} {...common} />
          <rect x="4" y="34" width="92" height="24" rx="5" fill={fill} {...common} />
          <rect x="4" y="62" width="92" height="24" rx="5" fill={fill} {...common} />
          <circle cx="16" cy="18" r="2.6" fill={stroke} stroke="none" />
          <circle cx="16" cy="46" r="2.6" fill={stroke} stroke="none" />
          <circle cx="16" cy="74" r="2.6" fill={stroke} stroke="none" />
        </svg>
      );

    case 'db.graph_db':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className={className} aria-hidden="true">
          <path d="M4 16 C4 7, 96 7, 96 16 L96 84 C96 93, 4 93, 4 84 Z" fill={fill} {...common} />
          <ellipse cx="50" cy="16" rx="46" ry="9" fill={headerFill} {...common} />
          <line x1="32" y1="52" x2="68" y2="44" stroke={stroke} strokeWidth="1.6" vectorEffect={ve} />
          <line x1="32" y1="52" x2="56" y2="74" stroke={stroke} strokeWidth="1.6" vectorEffect={ve} />
          <line x1="68" y1="44" x2="56" y2="74" stroke={stroke} strokeWidth="1.6" vectorEffect={ve} />
          <circle cx="32" cy="52" r="5.5" fill={headerFill} stroke={stroke} strokeWidth="1.6" vectorEffect={ve} />
          <circle cx="68" cy="44" r="5.5" fill={headerFill} stroke={stroke} strokeWidth="1.6" vectorEffect={ve} />
          <circle cx="56" cy="74" r="5.5" fill={headerFill} stroke={stroke} strokeWidth="1.6" vectorEffect={ve} />
        </svg>
      );

    case 'db.columnar_db':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className={className} aria-hidden="true">
          <path d="M4 16 C4 7, 96 7, 96 16 L96 84 C96 93, 4 93, 4 84 Z" fill={fill} {...common} />
          <ellipse cx="50" cy="16" rx="46" ry="9" fill={headerFill} {...common} />
          <line x1="34" y1="25" x2="34" y2="90" stroke={stroke} strokeWidth="1.3" opacity="0.55" vectorEffect={ve} />
          <line x1="66" y1="25" x2="66" y2="90" stroke={stroke} strokeWidth="1.3" opacity="0.55" vectorEffect={ve} />
        </svg>
      );

    case 'db.data_warehouse':
      return (
        <svg viewBox="0 0 110 100" preserveAspectRatio="none" className={className} aria-hidden="true">
          <polygon points="55,4 106,24 106,94 4,94 4,24" fill={fill} {...common} />
          <rect x="16" y="36" width="78" height="16" rx="2" fill={headerFill} stroke={stroke} strokeWidth="1.3" vectorEffect={ve} />
          <rect x="16" y="56" width="78" height="14" rx="2" fill={headerFill} opacity="0.7" stroke={stroke} strokeWidth="1.3" vectorEffect={ve} />
          <rect x="16" y="74" width="78" height="14" rx="2" fill={headerFill} opacity="0.45" stroke={stroke} strokeWidth="1.3" vectorEffect={ve} />
        </svg>
      );

    case 'db.queue':
      return (
        <svg viewBox="0 0 140 60" preserveAspectRatio="none" className={className} aria-hidden="true">
          <rect x="4" y="6" width="132" height="48" rx="24" fill={fill} {...common} />
          <line x1="34" y1="6" x2="34" y2="54" stroke={stroke} strokeWidth="1.4" opacity="0.55" vectorEffect={ve} />
          <line x1="106" y1="6" x2="106" y2="54" stroke={stroke} strokeWidth="1.4" opacity="0.55" vectorEffect={ve} />
          <line x1="122" y1="6" x2="122" y2="54" stroke={stroke} strokeWidth="1.4" opacity="0.55" vectorEffect={ve} />
        </svg>
      );

    case 'erd.weak_entity':
      return (
        <svg viewBox="0 0 100 70" preserveAspectRatio="none" className={className} aria-hidden="true">
          <rect x="3" y="3" width="94" height="64" rx="4" fill={fill} {...common} />
          <rect x="9" y="9" width="82" height="52" rx="2" fill={headerFill} opacity="0.35" {...common} />
        </svg>
      );

    case 'erd.attribute':
    case 'uml.usecase':
    case 'basic.circle':
    case 'bpmn.start':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className={className} aria-hidden="true">
          <ellipse cx="50" cy="50" rx="46" ry="46" fill={headerFill} {...common} />
        </svg>
      );

    case 'erd.relationship':
    case 'flowchart.decision':
    case 'basic.diamond':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className={className} aria-hidden="true">
          <polygon points="50,3 97,50 50,97 3,50" fill={headerFill} {...common} />
        </svg>
      );

    case 'erd.weak_relationship':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className={className} aria-hidden="true">
          <polygon points="50,3 97,50 50,97 3,50" fill={fill} {...common} />
          <polygon points="50,12 88,50 50,88 12,50" fill={headerFill} opacity="0.5" {...common} />
        </svg>
      );

    // =========================================================================
    // Flowchart ISO 5807 & Basic Polygons
    // =========================================================================
    case 'flowchart.terminal':
    case 'basic.pill':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio="none" className={className} aria-hidden="true">
          <rect x="3" y="3" width="114" height="54" rx="27" ry="27" fill={headerFill} {...common} />
        </svg>
      );

    case 'flowchart.subprocess':
      return (
        <svg viewBox="0 0 120 70" preserveAspectRatio="none" className={className} aria-hidden="true">
          <rect x="3" y="3" width="114" height="64" rx="4" fill={fill} {...common} />
          <line x1="15" y1="3" x2="15" y2="67" {...common} />
          <line x1="105" y1="3" x2="105" y2="67" {...common} />
        </svg>
      );

    case 'flowchart.io':
    case 'basic.parallelogram':
      return (
        <svg viewBox="0 0 120 70" preserveAspectRatio="none" className={className} aria-hidden="true">
          <polygon points="18,3 116,3 102,67 4,67" fill={fill} {...common} />
        </svg>
      );

    case 'flowchart.document':
      return (
        <svg viewBox="0 0 100 80" preserveAspectRatio="none" className={className} aria-hidden="true">
          <path d="M4 4 L96 4 L96 64 Q72 52 50 66 Q28 80 4 66 Z" fill={fill} {...common} />
        </svg>
      );

    case 'flowchart.multi_document':
      return (
        <svg viewBox="0 0 110 90" preserveAspectRatio="none" className={className} aria-hidden="true">
          <path d="M14 4 L106 4 L106 58 Q84 48 64 60 L14 60 Z" fill={headerFill} opacity="0.65" {...common} />
          <path d="M9 11 L101 11 L101 66 Q79 56 59 68 L9 68 Z" fill={headerFill} opacity="0.8" {...common} />
          <path d="M4 18 L96 18 L96 74 Q73 62 50 76 Q27 88 4 76 Z" fill={fill} {...common} />
        </svg>
      );

    case 'flowchart.manual_input':
      return (
        <svg viewBox="0 0 120 70" preserveAspectRatio="none" className={className} aria-hidden="true">
          <polygon points="4,22 116,4 116,66 4,66" fill={fill} {...common} />
        </svg>
      );

    case 'flowchart.manual_op':
      return (
        <svg viewBox="0 0 120 70" preserveAspectRatio="none" className={className} aria-hidden="true">
          <polygon points="4,4 116,4 100,66 20,66" fill={fill} {...common} />
        </svg>
      );

    case 'flowchart.preparation':
    case 'basic.hexagon':
    case 'arch.microservice':
      return (
        <svg viewBox="0 0 120 70" preserveAspectRatio="none" className={className} aria-hidden="true">
          <polygon points="20,4 100,4 116,35 100,66 20,66 4,35" fill={fill} {...common} />
        </svg>
      );

    case 'flowchart.delay':
      return (
        <svg viewBox="0 0 120 70" preserveAspectRatio="none" className={className} aria-hidden="true">
          <path d="M4 4 L82 4 A34 31 0 0 1 82 66 L4 66 Z" fill={fill} {...common} />
        </svg>
      );

    case 'flowchart.loop_limit':
      return (
        <svg viewBox="0 0 120 70" preserveAspectRatio="none" className={className} aria-hidden="true">
          <polygon points="18,4 102,4 116,18 116,66 4,66 4,18" fill={fill} {...common} />
        </svg>
      );

    case 'flowchart.collate':
      return (
        <svg viewBox="0 0 80 100" preserveAspectRatio="none" className={className} aria-hidden="true">
          <polygon points="6,4 74,4 6,96 74,96" fill={headerFill} {...common} />
        </svg>
      );

    case 'flowchart.stored_data':
      return (
        <svg viewBox="0 0 120 70" preserveAspectRatio="none" className={className} aria-hidden="true">
          <path d="M18 4 L112 4 C96 20, 96 50, 112 66 L18 66 C4 50, 4 20, 18 4 Z" fill={fill} {...common} />
        </svg>
      );

    case 'flowchart.internal_storage':
      return (
        <svg viewBox="0 0 100 80" preserveAspectRatio="none" className={className} aria-hidden="true">
          <rect x="4" y="4" width="92" height="72" rx="4" fill={fill} {...common} />
          <line x1="18" y1="4" x2="18" y2="76" {...common} />
          <line x1="4" y1="18" x2="96" y2="18" {...common} />
        </svg>
      );

    case 'flowchart.display':
      return (
        <svg viewBox="0 0 120 70" preserveAspectRatio="none" className={className} aria-hidden="true">
          <path d="M26 4 L100 4 C118 20, 118 50, 100 66 L26 66 L4 35 Z" fill={fill} {...common} />
        </svg>
      );

    case 'basic.double_circle':
    case 'bpmn.intermediate':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className={className} aria-hidden="true">
          <circle cx="50" cy="50" r="46" fill={headerFill} {...common} />
          <circle cx="50" cy="50" r="38" fill="none" {...common} />
        </svg>
      );

    case 'basic.pentagon':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className={className} aria-hidden="true">
          <polygon points="50,4 96,38 78,96 22,96 4,38" fill={fill} {...common} />
        </svg>
      );

    case 'basic.triangle':
      return (
        <svg viewBox="0 0 100 90" preserveAspectRatio="none" className={className} aria-hidden="true">
          <polygon points="50,4 96,86 4,86" fill={headerFill} {...common} />
        </svg>
      );

    case 'basic.cloud':
      return (
        <svg viewBox="0 0 140 90" preserveAspectRatio="none" className={className} aria-hidden="true">
          <path
            d="M32 76 C14 76 4 64 4 50 C4 37 14 27 27 27 C31 12 46 4 63 4 C82 4 98 15 102 31 C106 29 111 28 116 28 C129 28 136 39 136 52 C136 65 126 76 112 76 Z"
            fill={headerFill}
            {...common}
          />
        </svg>
      );

    case 'basic.sticky_note':
    case 'uml.note':
      return (
        <svg viewBox="0 0 100 80" preserveAspectRatio="none" className={className} aria-hidden="true">
          <polygon points="4,4 80,4 96,20 96,76 4,76" fill={headerFill} {...common} />
          <polyline points="80,4 80,20 96,20" fill={fill} {...common} />
        </svg>
      );

    // =========================================================================
    // UML Structural & Behavioral + BPMN + Architecture + CS/AI
    // =========================================================================
    case 'uml.package':
      return (
        <svg viewBox="0 0 120 90" preserveAspectRatio="none" className={className} aria-hidden="true">
          <path d="M4 22 L4 6 L48 6 L54 22 Z" fill={headerFill} {...common} />
          <rect x="4" y="22" width="112" height="64" rx="3" fill={fill} {...common} />
        </svg>
      );

    case 'uml.component':
      return (
        <svg viewBox="0 0 120 80" preserveAspectRatio="none" className={className} aria-hidden="true">
          <rect x="16" y="4" width="100" height="72" rx="4" fill={fill} {...common} />
          <rect x="4" y="16" width="24" height="14" rx="2" fill={headerFill} {...common} />
          <rect x="4" y="46" width="24" height="14" rx="2" fill={headerFill} {...common} />
        </svg>
      );

    case 'uml.node_cube':
      return (
        <svg viewBox="0 0 120 90" preserveAspectRatio="none" className={className} aria-hidden="true">
          <polygon points="4,18 20,4 116,4 100,18" fill={headerFill} {...common} />
          <polygon points="100,18 116,4 116,72 100,86" fill={headerFill} opacity="0.8" {...common} />
          <rect x="4" y="18" width="96" height="68" fill={fill} {...common} />
        </svg>
      );

    case 'uml.artifact':
      return (
        <svg viewBox="0 0 120 75" preserveAspectRatio="none" className={className} aria-hidden="true">
          <rect x="4" y="4" width="112" height="67" rx="4" fill={fill} {...common} />
          <polygon points="90,11 103,11 108,16 108,32 90,32" fill={headerFill} stroke={stroke} strokeWidth="1.4" vectorEffect={ve} />
        </svg>
      );

    case 'uml.lollipop':
      return (
        <svg viewBox="0 0 80 80" className={className} aria-hidden="true">
          <line x1="12" y1="40" x2="42" y2="40" {...common} />
          <circle cx="56" cy="40" r="14" fill={headerFill} {...common} />
        </svg>
      );

    case 'uml.actor':
    case 'uml.business_actor':
      return (
        <svg viewBox="0 0 80 96" className={className} aria-hidden="true">
          <circle cx="40" cy="18" r="12" fill={headerFill} {...common} />
          {shapeId === 'uml.business_actor' && (
            <line x1="30" y1="12" x2="50" y2="22" stroke={stroke} strokeWidth="1.5" />
          )}
          <line x1="40" y1="30" x2="40" y2="62" {...common} />
          <line x1="16" y1="44" x2="64" y2="44" {...common} />
          <line x1="40" y1="62" x2="20" y2="90" {...common} />
          <line x1="40" y1="62" x2="60" y2="90" {...common} />
        </svg>
      );

    case 'uml.initial_state':
      return (
        <svg viewBox="0 0 80 80" className={className} aria-hidden="true">
          <circle cx="40" cy="40" r="28" fill={stroke} stroke={stroke} strokeWidth="2" />
        </svg>
      );

    case 'uml.final_state':
      return (
        <svg viewBox="0 0 80 80" className={className} aria-hidden="true">
          <circle cx="40" cy="40" r="34" fill={fill} {...common} />
          <circle cx="40" cy="40" r="21" fill={stroke} stroke="none" />
        </svg>
      );

    case 'uml.fork_join':
      return (
        <svg viewBox="0 0 120 24" preserveAspectRatio="none" className={className} aria-hidden="true">
          <rect x="2" y="4" width="116" height="16" rx="4" fill={stroke} stroke={stroke} strokeWidth="1.5" vectorEffect={ve} />
        </svg>
      );

    case 'uml.lifeline':
      return (
        <svg viewBox="0 0 100 120" preserveAspectRatio="none" className={className} aria-hidden="true">
          <rect x="8" y="4" width="84" height="34" rx="4" fill={headerFill} {...common} />
          <line x1="50" y1="38" x2="50" y2="116" stroke={stroke} strokeWidth="2" strokeDasharray="6 4" vectorEffect={ve} />
        </svg>
      );

    case 'uml.activation':
      return (
        <svg viewBox="0 0 40 120" preserveAspectRatio="none" className={className} aria-hidden="true">
          <rect x="8" y="4" width="24" height="112" rx="3" fill={headerFill} {...common} />
        </svg>
      );

    case 'uml.swimlane':
      return (
        <svg viewBox="0 0 140 90" preserveAspectRatio="none" className={className} aria-hidden="true">
          <rect x="3" y="3" width="134" height="84" rx="4" fill={fill} {...common} />
          <rect x="3" y="3" width="134" height="24" rx="4" fill={headerFill} {...common} />
        </svg>
      );

    case 'bpmn.end':
      return (
        <svg viewBox="0 0 100 100" className={className} aria-hidden="true">
          <circle cx="50" cy="50" r="44" fill={headerFill} stroke={stroke} strokeWidth="6" />
        </svg>
      );

    case 'bpmn.terminate':
      return (
        <svg viewBox="0 0 100 100" className={className} aria-hidden="true">
          <circle cx="50" cy="50" r="44" fill={fill} stroke={stroke} strokeWidth="5" />
          <circle cx="50" cy="50" r="27" fill={stroke} stroke="none" />
        </svg>
      );

    case 'bpmn.message_event':
      return (
        <svg viewBox="0 0 100 100" className={className} aria-hidden="true">
          <circle cx="50" cy="50" r="44" fill={headerFill} stroke={stroke} strokeWidth="2.5" />
          <rect x="27" y="34" width="46" height="32" rx="2" fill={fill} stroke={stroke} strokeWidth="2.2" />
          <polyline points="27,34 50,53 73,34" fill="none" stroke={stroke} strokeWidth="2.2" />
        </svg>
      );

    case 'bpmn.timer_event':
      return (
        <svg viewBox="0 0 100 100" className={className} aria-hidden="true">
          <circle cx="50" cy="50" r="44" fill={headerFill} stroke={stroke} strokeWidth="2.5" />
          <circle cx="50" cy="50" r="35" fill={fill} stroke={stroke} strokeWidth="2" />
          <polyline points="50,27 50,50 66,58" fill="none" stroke={stroke} strokeWidth="2.6" strokeLinecap="round" />
        </svg>
      );

    case 'bpmn.gateway_exclusive':
    case 'bpmn.gateway_parallel':
    case 'bpmn.gateway_inclusive':
      return (
        <svg viewBox="0 0 100 100" className={className} aria-hidden="true">
          <polygon points="50,4 96,50 50,96 4,50" fill={headerFill} stroke={stroke} strokeWidth="2.5" strokeLinejoin="round" />
          {shapeId === 'bpmn.gateway_exclusive' && (
            <>
              <line x1="35" y1="35" x2="65" y2="65" stroke={stroke} strokeWidth="4" strokeLinecap="round" />
              <line x1="65" y1="35" x2="35" y2="65" stroke={stroke} strokeWidth="4" strokeLinecap="round" />
            </>
          )}
          {shapeId === 'bpmn.gateway_parallel' && (
            <>
              <line x1="50" y1="30" x2="50" y2="70" stroke={stroke} strokeWidth="4.5" strokeLinecap="round" />
              <line x1="30" y1="50" x2="70" y2="50" stroke={stroke} strokeWidth="4.5" strokeLinecap="round" />
            </>
          )}
          {shapeId === 'bpmn.gateway_inclusive' && (
            <circle cx="50" cy="50" r="18" fill="none" stroke={stroke} strokeWidth="4.5" />
          )}
        </svg>
      );

    case 'arch.browser':
      return (
        <svg viewBox="0 0 120 80" preserveAspectRatio="none" className={className} aria-hidden="true">
          <rect x="3" y="3" width="114" height="74" rx="6" fill={fill} {...common} />
          <rect x="3" y="3" width="114" height="17" rx="6" fill={headerFill} {...common} />
          <circle cx="13" cy="11.5" r="2.2" fill={stroke} stroke="none" />
          <circle cx="21" cy="11.5" r="2.2" fill={stroke} stroke="none" />
          <circle cx="29" cy="11.5" r="2.2" fill={stroke} stroke="none" />
        </svg>
      );

    case 'arch.console':
      return (
        <svg viewBox="0 0 120 80" preserveAspectRatio="none" className={className} aria-hidden="true">
          <rect x="3" y="3" width="114" height="74" rx="6" fill={fill} {...common} />
          <polyline points="14,16 22,22 14,28" fill="none" stroke={stroke} strokeWidth="2" vectorEffect={ve} />
          <line x1="26" y1="28" x2="38" y2="28" stroke={stroke} strokeWidth="2" vectorEffect={ve} />
        </svg>
      );

    case 'cs.array':
      return (
        <svg viewBox="0 0 120 50" preserveAspectRatio="none" className={className} aria-hidden="true">
          <rect x="3" y="4" width="114" height="42" rx="4" fill={fill} {...common} />
          <line x1="31" y1="4" x2="31" y2="46" {...common} />
          <line x1="60" y1="4" x2="60" y2="46" {...common} />
          <line x1="89" y1="4" x2="89" y2="46" {...common} />
        </svg>
      );

    case 'cs.linked_node':
      return (
        <svg viewBox="0 0 120 54" preserveAspectRatio="none" className={className} aria-hidden="true">
          <rect x="3" y="4" width="114" height="46" rx="5" fill={fill} {...common} />
          <line x1="82" y1="4" x2="82" y2="50" {...common} />
          <circle cx="99" cy="27" r="4" fill={stroke} stroke="none" />
        </svg>
      );

    case 'cs.tree_node':
      return (
        <svg viewBox="0 0 100 100" className={className} aria-hidden="true">
          <circle cx="50" cy="50" r="44" fill={headerFill} stroke={stroke} strokeWidth="3" />
        </svg>
      );

    case 'cs.stack':
      return (
        <svg viewBox="0 0 100 84" preserveAspectRatio="none" className={className} aria-hidden="true">
          <polyline points="6,10 6,80 94,80 94,10" fill="none" {...common} />
          <rect x="14" y="24" width="72" height="14" rx="2" fill={headerFill} stroke={stroke} strokeWidth="1.4" vectorEffect={ve} />
          <rect x="14" y="42" width="72" height="14" rx="2" fill={fill} stroke={stroke} strokeWidth="1.4" vectorEffect={ve} />
          <rect x="14" y="60" width="72" height="14" rx="2" fill={fill} stroke={stroke} strokeWidth="1.4" vectorEffect={ve} />
        </svg>
      );

    case 'cs.folder':
      return (
        <svg viewBox="0 0 120 84" preserveAspectRatio="none" className={className} aria-hidden="true">
          <path d="M4 14 Q4 6 12 6 L44 6 L54 18 L108 18 Q116 18 116 26 L116 74 Q116 80 108 80 L12 80 Q4 80 4 74 Z" fill={fill} {...common} />
        </svg>
      );

    case 'uml.state':
    case 'bpmn.task':
    case 'basic.rounded':
    case 'arch.container':
    case 'arch.system':
    case 'cs.neural_layer':
    case 'cs.ai_agent':
      return (
        <svg viewBox="0 0 120 70" preserveAspectRatio="none" className={className} aria-hidden="true">
          <rect x="3" y="3" width="114" height="64" rx="12" fill={fill} {...common} />
          {(shapeId === 'arch.system' || shapeId === 'arch.container' || shapeId === 'cs.ai_agent') && (
            <rect x="3" y="3" width="114" height="10" rx="4" fill={headerFill} stroke="none" />
          )}
        </svg>
      );

    // Default clean rect ('flowchart.process', 'basic.rect', 'arch.person', etc.)
    default:
      return (
        <svg viewBox="0 0 120 70" preserveAspectRatio="none" className={className} aria-hidden="true">
          <rect x="3" y="3" width="114" height="64" rx="4" fill={fill} {...common} />
        </svg>
      );
  }
}
