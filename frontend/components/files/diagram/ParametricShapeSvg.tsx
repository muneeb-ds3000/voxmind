'use client';

import { ParametricBasicSvg } from './ParametricBasicSvg';
import { ParametricTechSvg } from './ParametricTechSvg';

/**
 * Pure parametric SVG silhouettes for Flowchart (ISO 5807), ERD / Chen,
 * BPMN 2.0, DFD, C4 miniatures, and delegating UML/Network/UI/Enterprise shapes
 * to `ParametricTechSvg`.
 */

interface ParametricShapeSvgProps {
  shapeId: string;
  fill: string;
  stroke: string;
  headerFill: string;
  strokeWidth?: number;
  strokeDasharray?: string;
  gradientId?: string;
  gradientColor?: string;
  gradientDirection?: 'south' | 'north' | 'east' | 'west';
  rounded?: boolean;
  preserveAspectRatio?: string;
  className?: string;
}

function gradientCoords(dir?: 'south' | 'north' | 'east' | 'west') {
  switch (dir) {
    case 'north':
      return { x1: '0%', y1: '100%', x2: '0%', y2: '0%' };
    case 'east':
      return { x1: '0%', y1: '0%', x2: '100%', y2: '0%' };
    case 'west':
      return { x1: '100%', y1: '0%', x2: '0%', y2: '0%' };
    case 'south':
    default:
      return { x1: '0%', y1: '0%', x2: '0%', y2: '100%' };
  }
}

export function ParametricShapeSvg({
  shapeId,
  fill,
  stroke,
  headerFill,
  strokeWidth = 2,
  strokeDasharray,
  gradientId,
  gradientColor,
  gradientDirection = 'south',
  rounded,
  preserveAspectRatio = 'none',
  className = 'h-full w-full',
}: ParametricShapeSvgProps) {
  const ve = 'non-scaling-stroke' as const;
  const hasGradient = Boolean(gradientId && gradientColor && fill !== 'none');
  const effectiveFill = hasGradient ? `url(#${gradientId})` : fill;

  const common = {
    stroke,
    strokeWidth,
    strokeDasharray,
    vectorEffect: ve,
    strokeLinejoin: 'round' as const,
    strokeLinecap: 'round' as const,
  };

  const gradDef = hasGradient ? (
    <defs>
      <linearGradient id={gradientId} {...gradientCoords(gradientDirection)}>
        <stop offset="0%" stopColor={fill} />
        <stop offset="100%" stopColor={gradientColor} />
      </linearGradient>
    </defs>
  ) : null;

  const basic = ParametricBasicSvg({
    shapeId,
    effectiveFill,
    stroke,
    headerFill,
    strokeWidth,
    strokeDasharray,
    preserveAspectRatio,
    className,
    gradientDef: gradDef,
  });
  if (basic) return basic;

  const tech = ParametricTechSvg({
    shapeId,
    fill,
    stroke,
    headerFill,
    effectiveFill,
    strokeWidth,
    strokeDasharray,
    rounded,
    preserveAspectRatio,
    className,
    gradientDef: gradDef,
  });
  if (tech) return tech;

  switch (shapeId) {
    // =========================================================================
    // 1. Standard Flowchart Shapes (ISO 5807)
    // =========================================================================
    case 'flowchart.process':
    case 'dfd.external_entity':
      return (
        <svg viewBox="0 0 100 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <rect
            x="2"
            y="2"
            width="96"
            height="56"
            rx={shapeId === 'dfd.external_entity' ? 1 : rounded ? 10 : 2}
            fill={effectiveFill}
            {...common}
          />
        </svg>
      );

    case 'flowchart.terminator':
      return (
        <svg viewBox="0 0 120 50" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <rect x="2" y="2" width="116" height="46" rx="23" ry="23" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'flowchart.decision':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <polygon points="50,3 97,50 50,97 3,50" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'flowchart.subprocess':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <rect x="2" y="2" width="116" height="56" rx={rounded ? 8 : 2} fill={effectiveFill} {...common} />
          <line x1="16" y1="2" x2="16" y2="58" {...common} />
          <line x1="104" y1="2" x2="104" y2="58" {...common} />
        </svg>
      );

    case 'flowchart.delay':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <path d="M2 2 L76 2 C108 2, 118 14, 118 30 C118 46, 108 58, 76 58 L2 58 Z" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'flowchart.preparation':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <polygon points="18,2 102,2 118,30 102,58 18,58 2,30" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'flowchart.manual_op':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <polygon points="2,2 118,2 102,58 18,58" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'flowchart.loop_start':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <polygon points="18,2 102,2 118,18 118,58 2,58 2,18" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'flowchart.loop_end':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <polygon points="2,2 118,2 118,42 102,58 18,58 2,42" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'flowchart.or_junction':
      return (
        <svg viewBox="0 0 80 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <circle cx="40" cy="40" r="34" fill={effectiveFill} {...common} />
          <line x1="40" y1="16" x2="40" y2="64" {...common} />
          <line x1="16" y1="40" x2="64" y2="40" {...common} />
        </svg>
      );

    case 'flowchart.summing_junction':
      return (
        <svg viewBox="0 0 80 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <circle cx="40" cy="40" r="34" fill={effectiveFill} {...common} />
          <line x1="18" y1="18" x2="62" y2="62" {...common} />
          <line x1="62" y1="18" x2="18" y2="62" {...common} />
        </svg>
      );

    case 'flowchart.io':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <polygon points="18,2 118,2 102,58 2,58" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'flowchart.document':
      return (
        <svg viewBox="0 0 120 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <path d="M2 2 L118 2 L118 62 C92 48, 60 80, 2 62 Z" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'flowchart.multi_document':
      return (
        <svg viewBox="0 0 120 84" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <path d="M18 4 L118 4 L118 54 C96 42, 70 68, 18 54 Z" fill={headerFill} {...common} />
          <path d="M10 12 L110 12 L110 62 C88 50, 62 76, 10 62 Z" fill={effectiveFill} {...common} />
          <path d="M2 20 L102 20 L102 70 C80 58, 54 84, 2 70 Z" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'flowchart.manual_input':
      return (
        <svg viewBox="0 0 120 70" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <polygon points="2,20 118,2 118,68 2,68" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'flowchart.display':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <path d="M24 2 L98 2 C116 14, 116 46, 98 58 L24 58 L2 30 Z" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'db.cylinder':
    case 'erd.database':
    case 'bpmn.data_store':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <path d="M 4 16 A 46 9 0 0 1 96 16 L 96 84 A 46 9 0 0 1 4 84 Z" fill={effectiveFill} {...common} />
          <ellipse cx="50" cy="16" rx="46" ry="9" fill={headerFill} {...common} />
        </svg>
      );

    case 'flowchart.internal_storage':
      return (
        <svg viewBox="0 0 100 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <rect x="2" y="2" width="96" height="76" rx="3" fill={effectiveFill} {...common} />
          <line x1="18" y1="2" x2="18" y2="78" {...common} />
          <line x1="2" y1="18" x2="98" y2="18" {...common} />
        </svg>
      );

    case 'flowchart.direct_storage':
    case 'erd.data_store':
      return (
        <svg viewBox="0 0 120 70" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <path d="M18 4 L102 4 C114 4, 114 66, 102 66 L18 66 C6 66, 6 4, 18 4 Z" fill={effectiveFill} {...common} />
          <ellipse cx="18" cy="35" rx="10" ry="31" fill={headerFill} {...common} />
          <path d="M90 4 C100 4, 100 66, 90 66" fill="none" {...common} />
        </svg>
      );

    case 'flowchart.sequential_storage':
      return (
        <svg viewBox="0 0 90 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <circle cx="42" cy="40" r="34" fill={effectiveFill} {...common} />
          <line x1="42" y1="74" x2="86" y2="74" {...common} strokeWidth={strokeWidth + 0.5} />
        </svg>
      );

    case 'flowchart.stored_data':
      return (
        <svg viewBox="0 0 120 64" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <path d="M22 4 L114 4 C100 18, 100 46, 114 60 L22 60 C2 46, 2 18, 22 4 Z" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'flowchart.paper_tape':
      return (
        <svg viewBox="0 0 120 64" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <path d="M3 14 Q30 2 60 14 T117 14 L117 50 Q90 62 60 50 T3 50 Z" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'flowchart.punched_card':
      return (
        <svg viewBox="0 0 120 64" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <polygon points="24,3 117,3 117,61 3,61 3,24" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'flowchart.collate':
      return (
        <svg viewBox="0 0 80 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <polygon points="6,4 74,4 40,40 74,76 6,76 40,40" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'flowchart.sort':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <polygon points="50,3 97,50 50,97 3,50" fill={effectiveFill} {...common} />
          <line x1="3" y1="50" x2="97" y2="50" {...common} />
        </svg>
      );

    case 'flowchart.merge':
      return (
        <svg viewBox="0 0 100 90" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <polygon points="4,4 96,4 50,86" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'flowchart.extract':
      return (
        <svg viewBox="0 0 100 90" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <polygon points="50,4 96,86 4,86" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'flowchart.on_page':
    case 'dfd.process_yd':
      return (
        <svg viewBox="0 0 80 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <circle cx="40" cy="40" r="35" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'flowchart.off_page':
      return (
        <svg viewBox="0 0 80 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <polygon points="4,4 76,4 76,52 40,76 4,52" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'flowchart.annotation':
      return (
        <svg viewBox="0 0 120 64" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="4" y="4" width="112" height="56" fill={effectiveFill} opacity="0.25" stroke="none" />
          <polyline points="28,4 4,4 4,60 28,60" fill="none" {...common} />
        </svg>
      );

    case 'flowchart.swimlane_h':
    case 'bpmn.pool':
    case 'bpmn.lane':
    case 'uml.activity_partition':
      return (
        <svg viewBox="0 0 160 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="2" y="2" width="156" height="76" fill={effectiveFill} {...common} />
          <rect x="2" y="2" width="24" height="76" fill={headerFill} {...common} />
          <line x1="26" y1="40" x2="158" y2="40" stroke={stroke} strokeWidth="1" opacity="0.35" vectorEffect={ve} />
        </svg>
      );

    case 'flowchart.swimlane_v':
    case 'bpmn.pool_vertical':
      return (
        <svg viewBox="0 0 100 120" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="2" y="2" width="96" height="116" fill={effectiveFill} {...common} />
          <rect x="2" y="2" width="96" height="22" fill={headerFill} {...common} />
        </svg>
      );

    // =========================================================================
    // 2. ERD / Database Schema
    // =========================================================================
    case 'erd.table':
      return (
        <svg viewBox="0 0 120 90" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="2" y="2" width="116" height="86" rx="5" fill={effectiveFill} {...common} />
          <rect x="2" y="2" width="116" height="24" rx="5" fill={headerFill} {...common} />
          <line x1="2" y1="46" x2="118" y2="46" stroke={stroke} strokeWidth="1" opacity="0.45" vectorEffect={ve} />
          <line x1="2" y1="67" x2="118" y2="67" stroke={stroke} strokeWidth="1" opacity="0.45" vectorEffect={ve} />
          <line x1="30" y1="26" x2="30" y2="88" stroke={stroke} strokeWidth="1" opacity="0.35" vectorEffect={ve} />
        </svg>
      );

    case 'erd.entity':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <rect x="3" y="3" width="114" height="54" rx="1" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'erd.weak_entity':
      return (
        <svg viewBox="0 0 120 64" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <rect x="2" y="2" width="116" height="60" rx="1" fill={effectiveFill} {...common} />
          <rect x="9" y="8" width="102" height="48" rx="1" fill="none" stroke={stroke} strokeWidth="1.5" vectorEffect={ve} />
        </svg>
      );

    case 'erd.attribute':
      return (
        <svg viewBox="0 0 120 64" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <ellipse cx="60" cy="32" rx="56" ry="28" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'erd.key_attribute':
      return (
        <svg viewBox="0 0 120 64" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <ellipse cx="60" cy="32" rx="56" ry="28" fill={effectiveFill} {...common} />
          <line x1="30" y1="45" x2="90" y2="45" stroke={stroke} strokeWidth="1.8" vectorEffect={ve} />
        </svg>
      );

    case 'erd.derived_attribute':
      return (
        <svg viewBox="0 0 120 64" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <ellipse
            cx="60"
            cy="32"
            rx="56"
            ry="28"
            fill={effectiveFill}
            stroke={stroke}
            strokeWidth={strokeWidth}
            strokeDasharray={strokeDasharray ?? '6 4'}
            vectorEffect={ve}
          />
        </svg>
      );

    case 'erd.multivalued_attribute':
      return (
        <svg viewBox="0 0 120 68" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <ellipse cx="60" cy="34" rx="57" ry="31" fill={effectiveFill} {...common} />
          <ellipse cx="60" cy="34" rx="50" ry="24" fill="none" stroke={stroke} strokeWidth="1.5" vectorEffect={ve} />
        </svg>
      );

    case 'erd.relationship':
      return (
        <svg viewBox="0 0 100 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <polygon points="50,3 97,40 50,77 3,40" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'erd.identifying_relationship':
      return (
        <svg viewBox="0 0 100 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <polygon points="50,3 97,40 50,77 3,40" fill={effectiveFill} {...common} />
          <polygon points="50,11 87,40 50,69 13,40" fill="none" stroke={stroke} strokeWidth="1.5" vectorEffect={ve} />
        </svg>
      );

    case 'erd.associative_entity':
      return (
        <svg viewBox="0 0 120 74" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <rect x="3" y="3" width="114" height="68" rx="2" fill={effectiveFill} {...common} />
          <polygon points="60,8 110,37 60,66 10,37" fill={headerFill} stroke={stroke} strokeWidth="1.4" vectorEffect={ve} />
        </svg>
      );

    // =========================================================================
    // 3. BPMN 2.0 (Events, Activities, Gateways, Data)
    // =========================================================================
    case 'bpmn.start':
    case 'bpmn.start_message':
    case 'bpmn.start_timer':
    case 'bpmn.start_signal':
    case 'bpmn.start_conditional':
    case 'bpmn.intermediate':
    case 'bpmn.intermediate_message':
    case 'bpmn.intermediate_timer':
    case 'bpmn.intermediate_error':
    case 'bpmn.end':
    case 'bpmn.end_terminate':
    case 'bpmn.end_error':
    case 'bpmn.end_message': {
      const isEnd = shapeId.startsWith('bpmn.end');
      const isInt = shapeId.startsWith('bpmn.intermediate');
      const isSolidEnd = shapeId === 'bpmn.end_terminate';
      const sw = isEnd ? strokeWidth + 2.5 : strokeWidth;
      return (
        <svg viewBox="0 0 80 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <circle cx="40" cy="40" r="33" fill={effectiveFill} stroke={stroke} strokeWidth={sw} />
          {isInt && <circle cx="40" cy="40" r="27" fill="none" stroke={stroke} strokeWidth="1.6" />}
          {isSolidEnd && <circle cx="40" cy="40" r="20" fill={stroke} />}
          {shapeId.includes('message') && (
            <g stroke={stroke} strokeWidth="2" fill={isEnd ? stroke : 'none'}>
              <rect x="23" y="29" width="34" height="22" rx="2" fill={isEnd ? stroke : effectiveFill} stroke={stroke} />
              <polyline points="23,30 40,42 57,30" fill="none" stroke={isEnd ? effectiveFill : stroke} strokeWidth="2" />
            </g>
          )}
          {shapeId.includes('timer') && (
            <g stroke={stroke} strokeWidth="2" fill="none">
              <circle cx="40" cy="40" r="16" />
              <polyline points="40,30 40,40 48,44" strokeLinecap="round" />
            </g>
          )}
          {shapeId.includes('signal') && (
            <polygon points="40,22 57,52 23,52" fill="none" stroke={stroke} strokeWidth="2" strokeLinejoin="round" />
          )}
          {shapeId.includes('conditional') && (
            <g stroke={stroke} strokeWidth="1.8" fill="none">
              <rect x="27" y="24" width="26" height="32" rx="2" />
              <line x1="32" y1="32" x2="48" y2="32" />
              <line x1="32" y1="39" x2="48" y2="39" />
              <line x1="32" y1="46" x2="48" y2="46" />
            </g>
          )}
          {shapeId.includes('error') && (
            <polygon
              points="44,20 27,44 39,44 35,60 53,36 41,36"
              fill={isEnd ? stroke : 'none'}
              stroke={stroke}
              strokeWidth="2"
              strokeLinejoin="round"
            />
          )}
        </svg>
      );
    }

    case 'bpmn.task':
    case 'bpmn.task_user':
    case 'bpmn.task_service':
    case 'bpmn.task_script':
    case 'bpmn.task_send':
    case 'bpmn.task_receive':
    case 'bpmn.task_manual':
    case 'bpmn.subprocess':
    case 'bpmn.call_activity': {
      const sw = shapeId === 'bpmn.call_activity' ? strokeWidth + 2 : strokeWidth;
      return (
        <svg viewBox="0 0 140 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <rect x="3" y="3" width="134" height="74" rx="12" fill={effectiveFill} {...common} strokeWidth={sw} />
          {shapeId === 'bpmn.task_user' && (
            <g transform="translate(10, 9)" stroke={stroke} strokeWidth="1.4" fill="none">
              <circle cx="7" cy="4" r="3" />
              <path d="M2 13 C2 9, 12 9, 12 13" />
            </g>
          )}
          {shapeId === 'bpmn.task_service' && (
            <g transform="translate(10, 9)" stroke={stroke} strokeWidth="1.4" fill="none">
              <circle cx="6" cy="8" r="4" strokeDasharray="2 1" />
              <circle cx="12" cy="5" r="3" strokeDasharray="2 1" />
            </g>
          )}
          {shapeId === 'bpmn.task_script' && (
            <g transform="translate(10, 9)" stroke={stroke} strokeWidth="1.3" fill="none">
              <rect x="2" y="1" width="10" height="12" rx="1.5" />
              <line x1="4" y1="5" x2="10" y2="5" />
              <line x1="4" y1="9" x2="10" y2="9" />
            </g>
          )}
          {(shapeId === 'bpmn.task_send' || shapeId === 'bpmn.task_receive') && (
            <g transform="translate(10, 9)">
              <rect
                x="1"
                y="2"
                width="14"
                height="10"
                rx="1"
                fill={shapeId === 'bpmn.task_send' ? stroke : 'none'}
                stroke={stroke}
                strokeWidth="1.4"
              />
              <polyline
                points="1,3 8,8 15,3"
                fill="none"
                stroke={shapeId === 'bpmn.task_send' ? effectiveFill : stroke}
                strokeWidth="1.3"
              />
            </g>
          )}
          {shapeId === 'bpmn.task_manual' && (
            <path d="M12 14 L18 14 L22 17 L18 21 L12 21 Z" fill="none" stroke={stroke} strokeWidth="1.4" />
          )}
          {(shapeId === 'bpmn.subprocess' || shapeId === 'bpmn.call_activity') && (
            <g stroke={stroke} strokeWidth="1.3" fill={headerFill}>
              <rect x="63" y="61" width="14" height="13" rx="2" />
              <line x1="70" y1="64" x2="70" y2="71" />
              <line x1="66.5" y1="67.5" x2="73.5" y2="67.5" />
            </g>
          )}
        </svg>
      );
    }

    case 'bpmn.gateway_xor':
    case 'bpmn.gateway_and':
    case 'bpmn.gateway_or':
    case 'bpmn.gateway_event':
    case 'bpmn.gateway_complex':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <polygon points="50,4 96,50 50,96 4,50" fill={effectiveFill} {...common} />
          {shapeId === 'bpmn.gateway_xor' && (
            <>
              <line x1="36" y1="36" x2="64" y2="64" stroke={stroke} strokeWidth="4" strokeLinecap="round" />
              <line x1="64" y1="36" x2="36" y2="64" stroke={stroke} strokeWidth="4" strokeLinecap="round" />
            </>
          )}
          {shapeId === 'bpmn.gateway_and' && (
            <>
              <line x1="50" y1="28" x2="50" y2="72" stroke={stroke} strokeWidth="4.5" strokeLinecap="round" />
              <line x1="28" y1="50" x2="72" y2="50" stroke={stroke} strokeWidth="4.5" strokeLinecap="round" />
            </>
          )}
          {shapeId === 'bpmn.gateway_or' && (
            <circle cx="50" cy="50" r="18" fill="none" stroke={stroke} strokeWidth="4" />
          )}
          {shapeId === 'bpmn.gateway_event' && (
            <>
              <circle cx="50" cy="50" r="20" fill="none" stroke={stroke} strokeWidth="2" />
              <circle cx="50" cy="50" r="16" fill="none" stroke={stroke} strokeWidth="1.5" />
              <polygon points="50,39 60,46 56,58 44,58 40,46" fill="none" stroke={stroke} strokeWidth="2" />
            </>
          )}
          {shapeId === 'bpmn.gateway_complex' && (
            <>
              <line x1="50" y1="28" x2="50" y2="72" stroke={stroke} strokeWidth="3.5" strokeLinecap="round" />
              <line x1="28" y1="50" x2="72" y2="50" stroke={stroke} strokeWidth="3.5" strokeLinecap="round" />
              <line x1="35" y1="35" x2="65" y2="65" stroke={stroke} strokeWidth="3" strokeLinecap="round" />
              <line x1="65" y1="35" x2="35" y2="65" stroke={stroke} strokeWidth="3" strokeLinecap="round" />
            </>
          )}
        </svg>
      );

    case 'bpmn.data_object':
      return (
        <svg viewBox="0 0 80 96" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <polygon points="8,4 54,4 72,22 72,92 8,92" fill={effectiveFill} {...common} />
          <polyline points="54,4 54,22 72,22" fill={headerFill} {...common} />
        </svg>
      );

    // =========================================================================
    // 4. DFD (Data Flow Diagrams) & C4 Thumbnail Previews
    // =========================================================================
    case 'dfd.datastore_yd':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="2" y="4" width="116" height="52" fill={effectiveFill} stroke="none" />
          <line x1="2" y1="4" x2="118" y2="4" {...common} />
          <line x1="2" y1="56" x2="118" y2="56" {...common} />
        </svg>
      );

    case 'dfd.process_gs':
      return (
        <svg viewBox="0 0 120 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="3" y="3" width="114" height="74" rx="12" fill={effectiveFill} {...common} />
          <line x1="3" y1="24" x2="117" y2="24" {...common} />
        </svg>
      );

    case 'dfd.datastore_gs':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="3" y="4" width="114" height="52" fill={effectiveFill} stroke="none" />
          <polyline points="117,4 3,4 3,56 117,56" fill="none" {...common} />
          <line x1="28" y1="4" x2="28" y2="56" {...common} />
        </svg>
      );

    case 'c4.person':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <circle cx="50" cy="22" r="15" fill={headerFill} {...common} />
          <rect x="8" y="38" width="84" height="56" rx="16" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'c4.system':
    case 'c4.external_system':
    case 'c4.container':
    case 'c4.component':
      return (
        <svg viewBox="0 0 120 74" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect
            x="3"
            y="3"
            width="114"
            height="68"
            rx="8"
            fill={effectiveFill}
            stroke={stroke}
            strokeWidth={strokeWidth}
            strokeDasharray={shapeId === 'c4.external_system' ? '5 4' : strokeDasharray}
            vectorEffect={ve}
          />
        </svg>
      );

    case 'c4.database':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <path d="M 6 18 A 44 10 0 0 1 94 18 L 94 82 A 44 10 0 0 1 6 82 Z" fill={effectiveFill} {...common} />
          <ellipse cx="50" cy="18" rx="44" ry="10" fill={headerFill} {...common} />
        </svg>
      );

    // =========================================================================
    // 5. Structured Card & Boundary Fallbacks (Thumbnails / Resizable Boxes)
    // =========================================================================
    case 'uml.class':
    case 'uml.interface':
    case 'uml.abstract':
    case 'uml.enum':
    case 'uml.template_class':
    case 'uml.object':
    case 'uml.deployment_spec':
    case 'uml.stereotype':
    case 'uml.metaclass':
    case 'uml.state':
    case 'sysml.block':
    case 'sysml.requirement':
      return (
        <svg viewBox="0 0 120 90" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="2" y="2" width="116" height="86" rx="5" fill={effectiveFill} {...common} />
          <rect x="2" y="2" width="116" height="24" rx="5" fill={headerFill} {...common} />
          <line x1="2" y1="56" x2="118" y2="56" stroke={stroke} strokeWidth="1.2" opacity="0.45" vectorEffect={ve} />
        </svg>
      );

    case 'c4.system_boundary':
    case 'c4.container_boundary':
    case 'uml.structured_classifier':
    case 'uml.system_boundary':
    case 'uml.interruptible_region':
    case 'uml.composite_state':
    case 'uml.timing_lifeline':
    case 'net.vpc_boundary':
    case 'net.subnet_boundary':
    case 'net.az_boundary':
      return (
        <svg viewBox="0 0 120 84" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect
            x="3"
            y="3"
            width="114"
            height="78"
            rx="6"
            fill="none"
            stroke={stroke}
            strokeWidth={strokeWidth}
            strokeDasharray="6 4"
            vectorEffect={ve}
          />
        </svg>
      );

    case 'uml.combined_fragment':
    case 'uml.interaction_use':
    case 'uml.interaction_frame':
      return (
        <svg viewBox="0 0 120 84" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="3" y="3" width="114" height="78" fill="none" {...common} />
          <polygon points="3,3 44,3 44,18 34,26 3,26" fill={headerFill} {...common} />
        </svg>
      );

    default:
      return (
        <svg viewBox="0 0 100 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradDef}
          <rect x="2" y="2" width="96" height="56" rx="8" fill={effectiveFill} {...common} />
        </svg>
      );
  }
}
