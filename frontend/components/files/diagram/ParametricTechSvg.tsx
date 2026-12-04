'use client';

/**
 * Parametric SVG primitives for UML 2.5 (Structural & Behavioral),
 * Network / Cloud / Kubernetes, UI Wireframes, and ArchiMate / SysML / EIP.
 */

export interface TechSvgProps {
  shapeId: string;
  fill: string;
  stroke: string;
  headerFill: string;
  effectiveFill: string;
  strokeWidth?: number;
  strokeDasharray?: string;
  rounded?: boolean;
  preserveAspectRatio?: string;
  className?: string;
  gradientDef?: React.ReactNode;
}

export function ParametricTechSvg({
  shapeId,
  stroke,
  headerFill,
  effectiveFill,
  strokeWidth = 2,
  strokeDasharray,
  rounded,
  preserveAspectRatio = 'none',
  className = 'h-full w-full',
  gradientDef,
}: TechSvgProps) {
  const ve = 'non-scaling-stroke' as const;
  const common = {
    stroke,
    strokeWidth,
    strokeDasharray,
    vectorEffect: ve,
    strokeLinejoin: 'round' as const,
    strokeLinecap: 'round' as const,
  };

  switch (shapeId) {
    // -------------------------------------------------------------------------
    // UML 2.5 Structural
    // -------------------------------------------------------------------------
    case 'uml.note':
      return (
        <svg viewBox="0 0 100 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="2,2 82,2 98,18 98,78 2,78" fill={effectiveFill} {...common} />
          <polyline points="82,2 82,18 98,18" fill={headerFill} {...common} />
        </svg>
      );

    case 'uml.component':
      return (
        <svg viewBox="0 0 140 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="10" y="3" width="127" height="74" rx={rounded ? 6 : 2} fill={effectiveFill} {...common} />
          <rect x="3" y="16" width="16" height="12" fill={headerFill} {...common} />
          <rect x="3" y="48" width="16" height="12" fill={headerFill} {...common} />
          <g transform="translate(114, 10)" stroke={stroke} strokeWidth="1.3" fill={headerFill}>
            <rect x="3" y="0" width="13" height="14" />
            <rect x="0" y="3" width="6" height="3" />
            <rect x="0" y="8" width="6" height="3" />
          </g>
        </svg>
      );

    case 'uml.port':
    case 'uml.packageable_element':
    case 'uml.part':
    case 'uml.object_node':
    case 'uml.comm_object':
      return (
        <svg viewBox="0 0 100 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="3" y="3" width="94" height="54" rx={rounded ? 6 : 1} fill={effectiveFill} {...common} />
        </svg>
      );

    case 'uml.role':
      return (
        <svg viewBox="0 0 100 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect
            x="3"
            y="3"
            width="94"
            height="54"
            rx="2"
            fill={effectiveFill}
            stroke={stroke}
            strokeWidth={strokeWidth}
            strokeDasharray={strokeDasharray ?? '5 4'}
            vectorEffect={ve}
          />
        </svg>
      );

    case 'uml.provided_interface':
      return (
        <svg viewBox="0 0 80 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <line x1="6" y1="40" x2="32" y2="40" {...common} />
          <circle cx="50" cy="40" r="18" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'uml.constraint':
      return (
        <svg viewBox="0 0 120 56" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect
            x="3"
            y="3"
            width="114"
            height="50"
            rx="4"
            fill={effectiveFill}
            stroke={stroke}
            strokeWidth={strokeWidth}
            strokeDasharray={strokeDasharray ?? '5 4'}
            vectorEffect={ve}
          />
        </svg>
      );

    case 'uml.qualifier':
      return (
        <svg viewBox="0 0 110 42" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="3" y="3" width="104" height="36" rx="1" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'uml.module':
      return (
        <svg viewBox="0 0 140 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="16" y="4" width="120" height="72" rx="2" fill={effectiveFill} {...common} />
          <rect x="3" y="16" width="24" height="14" fill={headerFill} {...common} />
          <rect x="3" y="48" width="24" height="14" fill={headerFill} {...common} />
        </svg>
      );

    case 'uml.subsystem':
      return (
        <svg viewBox="0 0 140 86" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="3" y="4" width="134" height="78" rx="3" fill={effectiveFill} {...common} />
          <text x="58" y="16" textAnchor="middle" fill={stroke} fontSize="7.5" fontWeight="700">
            «subsystem»
          </text>
          <path d="M118 10 v7 m-8 0 h16 v6 m-16 -6 v6 m8 -6 v6" fill="none" stroke={stroke} strokeWidth="1.4" vectorEffect={ve} />
        </svg>
      );

    case 'uml.required_interface':
      return (
        <svg viewBox="0 0 80 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <line x1="6" y1="40" x2="30" y2="40" {...common} />
          <path d="M56 18 A22 22 0 0 0 56 62" fill="none" {...common} strokeWidth={strokeWidth + 0.5} />
        </svg>
      );

    case 'uml.provided_required_interface':
      return (
        <svg viewBox="0 0 90 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <line x1="4" y1="40" x2="26" y2="40" {...common} />
          <circle cx="42" cy="40" r="14" fill={effectiveFill} {...common} />
          <path d="M44 18 A22 22 0 0 1 44 62" fill="none" {...common} strokeWidth={strokeWidth + 0.3} />
          <line x1="66" y1="40" x2="86" y2="40" {...common} />
        </svg>
      );

    case 'uml.artifact':
      return (
        <svg viewBox="0 0 100 76" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="2" y="2" width="96" height="72" rx="3" fill={effectiveFill} {...common} />
          <path d="M74 8 L88 8 L92 12 L92 28 L74 28 Z" fill={headerFill} stroke={stroke} strokeWidth="1.4" vectorEffect={ve} />
          <polyline points="88,8 88,12 92,12" fill="none" stroke={stroke} strokeWidth="1.4" vectorEffect={ve} />
        </svg>
      );

    case 'uml.node_cube':
    case 'uml.device':
    case 'uml.exec_env':
      return (
        <svg viewBox="0 0 120 84" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="3,16 18,3 117,3 117,68 102,81 3,81" fill={effectiveFill} {...common} />
          <polyline points="3,16 102,16 117,3" fill="none" {...common} />
          <line x1="102" y1="16" x2="102" y2="81" {...common} />
          {shapeId !== 'uml.node_cube' && (
            <text x="52" y="13" textAnchor="middle" fill={stroke} fontSize="7.5" fontWeight="600">
              {shapeId === 'uml.device' ? '«device»' : '«execEnv»'}
            </text>
          )}
        </svg>
      );

    case 'uml.package':
    case 'uml.profile':
      return (
        <svg viewBox="0 0 140 96" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <path d="M3 20 L3 5 L56 5 L64 20 Z" fill={headerFill} {...common} />
          <rect x="3" y="20" width="134" height="73" fill={effectiveFill} {...common} />
          {shapeId === 'uml.profile' && (
            <text x="30" y="15" textAnchor="middle" fill={stroke} fontSize="7" fontWeight="700">
              «profile»
            </text>
          )}
        </svg>
      );

    case 'uml.collaboration':
    case 'uml.collaboration_use':
      return (
        <svg viewBox="0 0 120 70" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <ellipse
            cx="60"
            cy="35"
            rx="56"
            ry="31"
            fill={effectiveFill}
            stroke={stroke}
            strokeWidth={strokeWidth}
            strokeDasharray={shapeId === 'uml.collaboration' ? strokeDasharray ?? '6 4' : strokeDasharray}
            vectorEffect={ve}
          />
        </svg>
      );

    // -------------------------------------------------------------------------
    // UML 2.5 Behavioral
    // -------------------------------------------------------------------------
    case 'uml.actor':
      return (
        <svg viewBox="0 0 80 106" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <circle cx="40" cy="20" r="14" fill={headerFill} {...common} />
          <line x1="40" y1="34" x2="40" y2="68" {...common} />
          <line x1="14" y1="46" x2="66" y2="46" {...common} />
          <line x1="40" y1="68" x2="18" y2="100" {...common} />
          <line x1="40" y1="68" x2="62" y2="100" {...common} />
        </svg>
      );

    case 'uml.usecase':
    case 'uml.usecase_ext':
      return (
        <svg viewBox="0 0 130 76" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <ellipse cx="65" cy="38" rx="61" ry="34" fill={effectiveFill} {...common} />
          {shapeId === 'uml.usecase_ext' && (
            <line x1="16" y1="48" x2="114" y2="48" stroke={stroke} strokeWidth="1.3" vectorEffect={ve} />
          )}
        </svg>
      );

    case 'uml.initial_node':
    case 'uml.junction':
      return (
        <svg viewBox="0 0 80 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <circle cx="40" cy="40" r={shapeId === 'uml.junction' ? 20 : 30} fill={stroke} stroke="none" />
        </svg>
      );

    case 'uml.activity_final':
      return (
        <svg viewBox="0 0 80 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <circle cx="40" cy="40" r="32" fill="none" {...common} />
          <circle cx="40" cy="40" r="20" fill={stroke} stroke="none" />
        </svg>
      );

    case 'uml.flow_final':
    case 'uml.exit_point':
      return (
        <svg viewBox="0 0 80 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <circle cx="40" cy="40" r="30" fill={effectiveFill} {...common} />
          <line x1="20" y1="20" x2="60" y2="60" {...common} />
          <line x1="60" y1="20" x2="20" y2="60" {...common} />
        </svg>
      );

    case 'uml.action':
    case 'uml.state_invariant':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="3" y="3" width="114" height="54" rx="18" ry="18" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'uml.decision_merge':
    case 'uml.choice_state':
      return (
        <svg viewBox="0 0 100 100" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="50,4 96,50 50,96 4,50" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'uml.submachine_state':
      return (
        <svg viewBox="0 0 140 72" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="3" y="3" width="134" height="66" rx="16" ry="16" fill={effectiveFill} {...common} />
          <g stroke={stroke} strokeWidth="1.4" fill="none" vectorEffect={ve}>
            <rect x="102" y="48" width="12" height="8" rx="2" />
            <rect x="120" y="48" width="12" height="8" rx="2" />
            <line x1="114" y1="52" x2="120" y2="52" />
          </g>
        </svg>
      );

    case 'uml.orthogonal_state':
      return (
        <svg viewBox="0 0 160 100" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="3" y="3" width="154" height="94" rx="16" ry="16" fill={effectiveFill} {...common} />
          <line x1="3" y1="26" x2="157" y2="26" {...common} />
          <line
            x1="3"
            y1="62"
            x2="157"
            y2="62"
            stroke={stroke}
            strokeWidth="1.5"
            strokeDasharray="5 4"
            vectorEffect={ve}
          />
        </svg>
      );

    case 'uml.call_behavior':
      return (
        <svg viewBox="0 0 140 66" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="3" y="3" width="134" height="60" rx="14" ry="14" fill={effectiveFill} {...common} />
          <path d="M122 44 v8 m-7 0 h14 v7 m-14 -7 v7 m7 -7 v7" fill="none" stroke={stroke} strokeWidth="1.5" vectorEffect={ve} />
        </svg>
      );

    case 'uml.input_pin':
      return (
        <svg viewBox="0 0 60 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="8" y="8" width="44" height="44" rx="2" fill={effectiveFill} {...common} />
          <path d="M18 30 H42 M35 23 L42 30 L35 37" fill="none" {...common} />
        </svg>
      );

    case 'uml.expansion_node':
      return (
        <svg viewBox="0 0 112 38" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="3" y="3" width="106" height="32" rx="2" fill={effectiveFill} {...common} />
          <line x1="30" y1="3" x2="30" y2="35" {...common} />
          <line x1="56" y1="3" x2="56" y2="35" {...common} />
          <line x1="82" y1="3" x2="82" y2="35" {...common} />
        </svg>
      );

    case 'uml.fork_join_h':
      return (
        <svg viewBox="0 0 140 20" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="2" y="3" width="136" height="14" rx="3" fill={stroke} stroke="none" />
        </svg>
      );

    case 'uml.fork_join_v':
      return (
        <svg viewBox="0 0 20 140" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="3" y="2" width="14" height="136" rx="3" fill={stroke} stroke="none" />
        </svg>
      );

    case 'uml.send_signal':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="3,4 96,4 117,30 96,56 3,56" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'uml.accept_event':
      return (
        <svg viewBox="0 0 120 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="3,4 117,4 117,56 3,56 24,30" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'uml.time_event':
      return (
        <svg viewBox="0 0 80 90" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="12,8 68,8 12,82 68,82" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'uml.central_buffer':
      return (
        <svg viewBox="0 0 120 64" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="3" y="3" width="114" height="58" rx="2" fill={effectiveFill} {...common} />
          <text x="60" y="16" textAnchor="middle" fill={stroke} fontSize="8" fontWeight="700">
            «centralBuffer»
          </text>
        </svg>
      );

    case 'uml.entry_point':
      return (
        <svg viewBox="0 0 80 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <circle cx="40" cy="40" r="28" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'uml.shallow_history':
    case 'uml.deep_history':
      return (
        <svg viewBox="0 0 80 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <circle cx="40" cy="40" r="32" fill={effectiveFill} {...common} />
          <text x="40" y="49" textAnchor="middle" fill={stroke} fontSize="26" fontWeight="800">
            {shapeId === 'uml.deep_history' ? 'H*' : 'H'}
          </text>
        </svg>
      );

    case 'uml.terminate':
    case 'uml.destruction':
      return (
        <svg viewBox="0 0 80 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <line x1="12" y1="12" x2="68" y2="68" {...common} strokeWidth={strokeWidth + 2} />
          <line x1="68" y1="12" x2="12" y2="68" {...common} strokeWidth={strokeWidth + 2} />
        </svg>
      );

    case 'uml.lifeline':
      return (
        <svg viewBox="0 0 120 200" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="6" y="4" width="108" height="44" rx="4" fill={headerFill} {...common} />
          <line x1="60" y1="48" x2="60" y2="196" stroke={stroke} strokeWidth="2" strokeDasharray="6 5" vectorEffect={ve} />
        </svg>
      );

    case 'uml.actor_lifeline':
      return (
        <svg viewBox="0 0 100 200" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <circle cx="50" cy="14" r="9" fill={headerFill} {...common} />
          <line x1="50" y1="23" x2="50" y2="43" {...common} />
          <line x1="34" y1="30" x2="66" y2="30" {...common} />
          <line x1="50" y1="43" x2="36" y2="60" {...common} />
          <line x1="50" y1="43" x2="64" y2="60" {...common} />
          <line x1="50" y1="64" x2="50" y2="196" stroke={stroke} strokeWidth="2" strokeDasharray="6 5" vectorEffect={ve} />
        </svg>
      );

    case 'uml.boundary_lifeline':
      return (
        <svg viewBox="0 0 100 200" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <line x1="20" y1="12" x2="20" y2="48" {...common} />
          <line x1="20" y1="30" x2="34" y2="30" {...common} />
          <circle cx="55" cy="30" r="20" fill={headerFill} {...common} />
          <line x1="50" y1="50" x2="50" y2="196" stroke={stroke} strokeWidth="2" strokeDasharray="6 5" vectorEffect={ve} />
        </svg>
      );

    case 'uml.control_lifeline':
      return (
        <svg viewBox="0 0 100 200" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <circle cx="50" cy="33" r="21" fill={headerFill} {...common} />
          <path d="M44 12 L54 4 M44 12 L54 19" fill="none" {...common} />
          <line x1="50" y1="54" x2="50" y2="196" stroke={stroke} strokeWidth="2" strokeDasharray="6 5" vectorEffect={ve} />
        </svg>
      );

    case 'uml.entity_lifeline':
      return (
        <svg viewBox="0 0 100 200" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <circle cx="50" cy="28" r="21" fill={headerFill} {...common} />
          <line x1="26" y1="49" x2="74" y2="49" {...common} />
          <line x1="50" y1="49" x2="50" y2="196" stroke={stroke} strokeWidth="2" strokeDasharray="6 5" vectorEffect={ve} />
        </svg>
      );

    case 'uml.database_lifeline':
      return (
        <svg viewBox="0 0 100 200" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <path d="M24 14 A26 6 0 0 1 76 14 L76 48 A26 6 0 0 1 24 48 Z" fill={effectiveFill} {...common} />
          <ellipse cx="50" cy="14" rx="26" ry="6" fill={headerFill} {...common} />
          <line x1="50" y1="54" x2="50" y2="196" stroke={stroke} strokeWidth="2" strokeDasharray="6 5" vectorEffect={ve} />
        </svg>
      );

    case 'uml.queue_lifeline':
      return (
        <svg viewBox="0 0 100 200" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <path d="M22 14 L78 14 A8 16 0 0 1 78 46 L22 46 A8 16 0 0 1 22 14 Z" fill={effectiveFill} {...common} />
          <ellipse cx="78" cy="30" rx="8" ry="16" fill={headerFill} {...common} />
          <line x1="50" y1="46" x2="50" y2="196" stroke={stroke} strokeWidth="2" strokeDasharray="6 5" vectorEffect={ve} />
        </svg>
      );

    case 'uml.collections_lifeline':
      return (
        <svg viewBox="0 0 100 200" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="24" y="8" width="64" height="34" rx="2" fill={effectiveFill} {...common} />
          <rect x="14" y="16" width="64" height="34" rx="2" fill={headerFill} {...common} />
          <line x1="50" y1="50" x2="50" y2="196" stroke={stroke} strokeWidth="2" strokeDasharray="6 5" vectorEffect={ve} />
        </svg>
      );

    case 'uml.active_lifeline':
      return (
        <svg viewBox="0 0 120 200" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="6" y="4" width="108" height="44" rx="3" fill={headerFill} {...common} />
          <line x1="16" y1="4" x2="16" y2="48" {...common} />
          <line x1="104" y1="4" x2="104" y2="48" {...common} />
          <line x1="60" y1="48" x2="60" y2="196" stroke={stroke} strokeWidth="2" strokeDasharray="6 5" vectorEffect={ve} />
        </svg>
      );

    case 'uml.found_message':
      return (
        <svg viewBox="0 0 90 40" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <circle cx="14" cy="20" r="7" fill={stroke} stroke="none" />
          <line x1="21" y1="20" x2="80" y2="20" {...common} />
          <polyline points="68,12 80,20 68,28" fill="none" {...common} />
        </svg>
      );

    case 'uml.lost_message':
      return (
        <svg viewBox="0 0 90 40" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <line x1="8" y1="20" x2="67" y2="20" {...common} />
          <polyline points="55,12 67,20 55,28" fill="none" {...common} />
          <circle cx="76" cy="20" r="7" fill={stroke} stroke="none" />
        </svg>
      );

    case 'uml.continuation':
      return (
        <svg viewBox="0 0 140 44" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="3" y="3" width="134" height="38" rx="19" ry="19" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'uml.boundary_object':
      return (
        <svg viewBox="0 0 96 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <line x1="12" y1="12" x2="12" y2="68" {...common} />
          <line x1="12" y1="40" x2="28" y2="40" {...common} />
          <circle cx="58" cy="40" r="30" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'uml.control_object':
      return (
        <svg viewBox="0 0 80 90" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <circle cx="40" cy="50" r="30" fill={effectiveFill} {...common} />
          <path d="M32 20 L46 8 M32 20 L46 30" fill="none" {...common} />
        </svg>
      );

    case 'uml.entity_object':
      return (
        <svg viewBox="0 0 80 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <circle cx="40" cy="36" r="29" fill={effectiveFill} {...common} />
          <line x1="10" y1="68" x2="70" y2="68" {...common} />
        </svg>
      );

    case 'uml.activation':
      return (
        <svg viewBox="0 0 36 120" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="4" y="3" width="28" height="114" rx="3" fill={headerFill} {...common} />
        </svg>
      );

    case 'uml.comm_message':
      return (
        <svg viewBox="0 0 140 44" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <line x1="10" y1="34" x2="124" y2="34" {...common} />
          <polygon points="116,28 132,34 116,40" fill={stroke} />
          <rect x="14" y="4" width="112" height="22" rx="4" fill={effectiveFill} stroke={stroke} strokeWidth="1.2" vectorEffect={ve} />
        </svg>
      );

    case 'uml.timing_waveform':
      return (
        <svg viewBox="0 0 220 76" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <polyline
            points="6,60 44,60 44,20 106,20 106,42 158,42 158,16 214,16"
            fill="none"
            stroke={stroke}
            strokeWidth={strokeWidth + 0.5}
            vectorEffect={ve}
          />
          <line x1="6" y1="70" x2="214" y2="70" stroke={stroke} strokeWidth="1" opacity="0.4" vectorEffect={ve} />
        </svg>
      );

    case 'uml.duration_constraint':
      return (
        <svg viewBox="0 0 130 50" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <line x1="8" y1="6" x2="8" y2="44" {...common} />
          <line x1="122" y1="6" x2="122" y2="44" {...common} />
          <line x1="8" y1="25" x2="122" y2="25" stroke={stroke} strokeWidth="1.5" strokeDasharray="4 3" vectorEffect={ve} />
        </svg>
      );

    case 'uml.time_observation':
      return (
        <svg viewBox="0 0 100 50" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="6" y="6" width="88" height="32" rx="16" fill={effectiveFill} {...common} />
          <line x1="50" y1="38" x2="50" y2="48" {...common} />
        </svg>
      );

    // -------------------------------------------------------------------------
    // Network, Cloud & Infrastructure
    // -------------------------------------------------------------------------
    case 'net.router':
      return (
        <svg viewBox="0 0 100 84" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <path d="M8 30 C8 16, 92 16, 92 30 L92 60 C92 74, 8 74, 8 60 Z" fill={effectiveFill} {...common} />
          <ellipse cx="50" cy="30" rx="42" ry="14" fill={headerFill} {...common} />
          <path d="M30 25 L44 30 L30 35 M70 25 L56 30 L70 35 M44 21 L50 17 L56 21 M44 39 L50 43 L56 39" fill="none" stroke={stroke} strokeWidth="2" strokeLinecap="round" />
        </svg>
      );

    case 'net.switch':
      return (
        <svg viewBox="0 0 120 70" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="6" y="14" width="108" height="44" rx="6" fill={effectiveFill} {...common} />
          <path d="M24 27 L92 27 M82 21 L94 27 L82 33" fill="none" stroke={stroke} strokeWidth="2.2" />
          <path d="M96 45 L28 45 M38 39 L26 45 L38 51" fill="none" stroke={stroke} strokeWidth="2.2" />
        </svg>
      );

    case 'net.firewall':
      return (
        <svg viewBox="0 0 100 84" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="8" y="12" width="84" height="60" rx="4" fill={effectiveFill} {...common} />
          <line x1="8" y1="32" x2="92" y2="32" {...common} />
          <line x1="8" y1="52" x2="92" y2="52" {...common} />
          <line x1="36" y1="12" x2="36" y2="32" {...common} />
          <line x1="66" y1="12" x2="66" y2="32" {...common} />
          <line x1="50" y1="32" x2="50" y2="52" {...common} />
          <line x1="36" y1="52" x2="36" y2="72" {...common} />
          <line x1="66" y1="52" x2="66" y2="72" {...common} />
          <path d="M50 22 L66 28 L66 44 C66 56 50 64 50 64 C50 64 34 56 34 44 L34 28 Z" fill={headerFill} stroke={stroke} strokeWidth="2" />
        </svg>
      );

    case 'net.load_balancer':
      return (
        <svg viewBox="0 0 110 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="6" y="8" width="98" height="64" rx="10" fill={effectiveFill} {...common} />
          <circle cx="30" cy="40" r="8" fill={headerFill} {...common} />
          <path d="M38 40 L78 22 M38 40 L84 40 M38 40 L78 58" fill="none" stroke={stroke} strokeWidth="2" />
          <polygon points="75,18 85,20 79,28" fill={stroke} />
          <polygon points="79,35 89,40 79,45" fill={stroke} />
          <polygon points="75,62 85,60 79,52" fill={stroke} />
        </svg>
      );

    case 'net.server_tower':
      return (
        <svg viewBox="0 0 80 110" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="14" y="6" width="52" height="98" rx="6" fill={effectiveFill} {...common} />
          <line x1="22" y1="22" x2="58" y2="22" {...common} />
          <line x1="22" y1="36" x2="58" y2="36" {...common} />
          <line x1="22" y1="50" x2="58" y2="50" {...common} />
          <circle cx="40" cy="84" r="5" fill={stroke} />
        </svg>
      );

    case 'net.blade_stack':
      return (
        <svg viewBox="0 0 100 90" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="8" y="8" width="84" height="22" rx="4" fill={headerFill} {...common} />
          <rect x="8" y="34" width="84" height="22" rx="4" fill={effectiveFill} {...common} />
          <rect x="8" y="60" width="84" height="22" rx="4" fill={effectiveFill} {...common} />
          <circle cx="20" cy="19" r="3" fill={stroke} />
          <circle cx="20" cy="45" r="3" fill={stroke} />
          <circle cx="20" cy="71" r="3" fill={stroke} />
          <line x1="58" y1="19" x2="82" y2="19" stroke={stroke} strokeWidth="2" />
          <line x1="58" y1="45" x2="82" y2="45" stroke={stroke} strokeWidth="2" />
          <line x1="58" y1="71" x2="82" y2="71" stroke={stroke} strokeWidth="2" />
        </svg>
      );

    case 'net.rack_42u':
      return (
        <svg viewBox="0 0 120 180" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="6" y="4" width="108" height="172" rx="4" fill={effectiveFill} {...common} />
          <rect x="6" y="4" width="108" height="22" rx="4" fill={headerFill} {...common} />
          <line x1="16" y1="26" x2="16" y2="170" stroke={stroke} strokeWidth="1.2" strokeDasharray="3 4" vectorEffect={ve} />
          <line x1="104" y1="26" x2="104" y2="170" stroke={stroke} strokeWidth="1.2" strokeDasharray="3 4" vectorEffect={ve} />
        </svg>
      );

    case 'net.cloud':
      return (
        <svg viewBox="0 0 140 86" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <path
            d="M32 76 L108 76 C126 76 135 64 135 50 C135 37 125 27 112 26 C108 11 94 3 78 3 C62 3 49 12 45 25 C40 23 34 22 28 24 C15 28 6 39 6 52 C6 66 17 76 32 76 Z"
            fill={effectiveFill}
            {...common}
          />
        </svg>
      );

    case 'net.k8s_pod':
    case 'net.k8s_service':
    case 'net.k8s_ingress':
    case 'net.k8s_deployment':
    case 'net.k8s_node':
    case 'net.k8s_pv': {
      const tag = shapeId.replace('net.k8s_', '').toUpperCase();
      return (
        <svg viewBox="0 0 90 86" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="45,4 82,20 86,58 62,82 28,82 4,58 8,20" fill={headerFill} {...common} />
          <circle cx="45" cy="40" r="18" fill={effectiveFill} stroke={stroke} strokeWidth="1.6" />
          <text x="45" y="44" textAnchor="middle" fill={stroke} fontSize="10" fontWeight="800">
            {tag.slice(0, 4)}
          </text>
        </svg>
      );
    }

    // -------------------------------------------------------------------------
    // UI Wireframes & Mockups
    // -------------------------------------------------------------------------
    case 'ui.browser':
      return (
        <svg viewBox="0 0 160 110" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="2" y="2" width="156" height="106" rx="6" fill={effectiveFill} {...common} />
          <rect x="2" y="2" width="156" height="24" rx="6" fill={headerFill} {...common} />
          <circle cx="14" cy="14" r="3" fill={stroke} />
          <circle cx="24" cy="14" r="3" fill={stroke} opacity="0.65" />
          <circle cx="34" cy="14" r="3" fill={stroke} opacity="0.4" />
          <rect x="46" y="8" width="98" height="12" rx="4" fill={effectiveFill} stroke={stroke} strokeWidth="1" vectorEffect={ve} />
        </svg>
      );

    case 'ui.mobile':
      return (
        <svg viewBox="0 0 90 150" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="4" y="3" width="82" height="144" rx="14" fill={effectiveFill} {...common} />
          <line x1="34" y1="12" x2="56" y2="12" stroke={stroke} strokeWidth="2.5" strokeLinecap="round" vectorEffect={ve} />
          <line x1="32" y1="138" x2="58" y2="138" stroke={stroke} strokeWidth="2.5" strokeLinecap="round" vectorEffect={ve} />
        </svg>
      );

    case 'ui.tablet':
      return (
        <svg viewBox="0 0 140 105" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="4" y="4" width="132" height="97" rx="10" fill={effectiveFill} {...common} />
          <circle cx="128" cy="52" r="3" fill={stroke} />
          <rect x="12" y="10" width="108" height="85" rx="2" fill="none" stroke={stroke} strokeWidth="1.2" opacity="0.5" vectorEffect={ve} />
        </svg>
      );

    case 'ui.modal':
      return (
        <svg viewBox="0 0 140 96" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="3" y="3" width="134" height="90" rx="8" fill={effectiveFill} {...common} />
          <rect x="3" y="3" width="134" height="22" rx="8" fill={headerFill} {...common} />
          <line x1="122" y1="10" x2="128" y2="16" stroke={stroke} strokeWidth="1.6" vectorEffect={ve} />
          <line x1="128" y1="10" x2="122" y2="16" stroke={stroke} strokeWidth="1.6" vectorEffect={ve} />
          <line x1="3" y1="70" x2="137" y2="70" stroke={stroke} strokeWidth="1.2" opacity="0.4" vectorEffect={ve} />
          <rect x="96" y="75" width="32" height="12" rx="3" fill={headerFill} stroke={stroke} strokeWidth="1.2" vectorEffect={ve} />
        </svg>
      );

    case 'ui.btn_primary':
      return (
        <svg viewBox="0 0 120 40" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="3" y="3" width="114" height="34" rx="8" fill={headerFill} {...common} />
        </svg>
      );

    case 'ui.btn_secondary':
      return (
        <svg viewBox="0 0 120 40" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="3" y="3" width="114" height="34" rx="8" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'ui.toggle':
      return (
        <svg viewBox="0 0 70 36" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="4" y="5" width="62" height="26" rx="13" fill={headerFill} {...common} />
          <circle cx="50" cy="18" r="9" fill={stroke} />
        </svg>
      );

    case 'ui.radio':
      return (
        <svg viewBox="0 0 40 40" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <circle cx="20" cy="20" r="15" fill={effectiveFill} {...common} />
          <circle cx="20" cy="20" r="7" fill={stroke} />
        </svg>
      );

    case 'ui.checkbox':
      return (
        <svg viewBox="0 0 40 40" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="5" y="5" width="30" height="30" rx="6" fill={headerFill} {...common} />
          <polyline points="12,21 18,27 29,14" fill="none" stroke={stroke} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    case 'ui.text_input':
      return (
        <svg viewBox="0 0 160 40" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="3" y="4" width="154" height="32" rx="6" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'ui.dropdown':
      return (
        <svg viewBox="0 0 160 40" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="3" y="4" width="154" height="32" rx="6" fill={effectiveFill} {...common} />
          <polyline points="136,16 143,24 150,16" fill="none" stroke={stroke} strokeWidth="2" vectorEffect={ve} />
        </svg>
      );

    case 'ui.search_bar':
      return (
        <svg viewBox="0 0 160 40" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="3" y="4" width="154" height="32" rx="16" fill={effectiveFill} {...common} />
          <circle cx="19" cy="18" r="5" fill="none" stroke={stroke} strokeWidth="1.8" />
          <line x1="23" y1="22" x2="27" y2="26" stroke={stroke} strokeWidth="2" />
        </svg>
      );

    case 'ui.date_picker':
      return (
        <svg viewBox="0 0 160 40" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="3" y="4" width="154" height="32" rx="6" fill={effectiveFill} {...common} />
          <rect x="132" y="12" width="16" height="16" rx="2" fill="none" stroke={stroke} strokeWidth="1.5" />
          <line x1="132" y1="17" x2="148" y2="17" stroke={stroke} strokeWidth="1.5" />
        </svg>
      );

    case 'ui.slider':
      return (
        <svg viewBox="0 0 160 36" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <line x1="10" y1="18" x2="150" y2="18" stroke={stroke} strokeWidth="3" opacity="0.35" strokeLinecap="round" />
          <line x1="10" y1="18" x2="96" y2="18" stroke={stroke} strokeWidth="3.5" strokeLinecap="round" />
          <circle cx="96" cy="18" r="8" fill={headerFill} {...common} />
        </svg>
      );

    case 'ui.tabs':
      return (
        <svg viewBox="0 0 180 40" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="4" y="6" width="54" height="28" rx="4" fill={headerFill} {...common} />
          <rect x="62" y="6" width="54" height="28" rx="4" fill={effectiveFill} stroke={stroke} strokeWidth="1.2" opacity="0.6" vectorEffect={ve} />
          <rect x="120" y="6" width="54" height="28" rx="4" fill={effectiveFill} stroke={stroke} strokeWidth="1.2" opacity="0.6" vectorEffect={ve} />
          <line x1="2" y1="34" x2="178" y2="34" {...common} />
        </svg>
      );

    case 'ui.breadcrumb':
      return (
        <svg viewBox="0 0 180 34" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="4" y="8" width="42" height="18" rx="4" fill={effectiveFill} stroke={stroke} strokeWidth="1.4" />
          <polyline points="54,12 60,17 54,22" fill="none" stroke={stroke} strokeWidth="1.8" />
          <rect x="68" y="8" width="48" height="18" rx="4" fill={effectiveFill} stroke={stroke} strokeWidth="1.4" />
          <polyline points="124,12 130,17 124,22" fill="none" stroke={stroke} strokeWidth="1.8" />
          <rect x="138" y="8" width="38" height="18" rx="4" fill={headerFill} stroke={stroke} strokeWidth="1.6" />
        </svg>
      );

    case 'ui.pagination':
      return (
        <svg viewBox="0 0 180 38" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {[14, 46, 78, 110, 142].map((x, idx) => (
            <rect
              key={x}
              x={x}
              y="6"
              width="26"
              height="26"
              rx="4"
              fill={idx === 2 ? headerFill : effectiveFill}
              stroke={stroke}
              strokeWidth="1.5"
            />
          ))}
        </svg>
      );

    case 'ui.avatar':
      return (
        <svg viewBox="0 0 80 80" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <circle cx="40" cy="40" r="35" fill={headerFill} {...common} />
          <circle cx="40" cy="29" r="11" fill={effectiveFill} {...common} />
          <path d="M18 64 C22 49, 58 49, 62 64" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'ui.image_placeholder':
      return (
        <svg viewBox="0 0 120 84" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="3" y="3" width="114" height="78" rx="4" fill={effectiveFill} {...common} />
          <line x1="3" y1="3" x2="117" y2="81" stroke={stroke} strokeWidth="1.4" opacity="0.6" vectorEffect={ve} />
          <line x1="117" y1="3" x2="3" y2="81" stroke={stroke} strokeWidth="1.4" opacity="0.6" vectorEffect={ve} />
        </svg>
      );

    case 'ui.data_table':
      return (
        <svg viewBox="0 0 150 96" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="3" y="3" width="144" height="90" rx="4" fill={effectiveFill} {...common} />
          <rect x="3" y="3" width="144" height="22" rx="4" fill={headerFill} {...common} />
          <line x1="3" y1="48" x2="147" y2="48" stroke={stroke} strokeWidth="1.2" opacity="0.55" vectorEffect={ve} />
          <line x1="3" y1="70" x2="147" y2="70" stroke={stroke} strokeWidth="1.2" opacity="0.55" vectorEffect={ve} />
          <line x1="52" y1="25" x2="52" y2="93" stroke={stroke} strokeWidth="1.2" opacity="0.45" vectorEffect={ve} />
          <line x1="102" y1="25" x2="102" y2="93" stroke={stroke} strokeWidth="1.2" opacity="0.45" vectorEffect={ve} />
        </svg>
      );

    // -------------------------------------------------------------------------
    // Enterprise & Systems (ArchiMate 3.0, SysML, EIP)
    // -------------------------------------------------------------------------
    case 'archi.actor':
      return (
        <svg viewBox="0 0 130 70" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="3" y="3" width="124" height="64" rx="2" fill={effectiveFill} {...common} />
          <circle cx="115" cy="11" r="3" fill="none" stroke={stroke} strokeWidth="1.2" />
          <path d="M115 14 L115 21 M111 17 L119 17 M115 21 L111 26 M115 21 L119 26" stroke={stroke} strokeWidth="1.2" fill="none" />
        </svg>
      );

    case 'archi.app_component':
      return (
        <svg viewBox="0 0 130 70" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="3" y="3" width="124" height="64" rx="2" fill={effectiveFill} {...common} />
          <rect x="108" y="8" width="12" height="14" fill={headerFill} stroke={stroke} strokeWidth="1.2" />
          <rect x="105" y="11" width="5" height="3" fill={effectiveFill} stroke={stroke} strokeWidth="1.1" />
          <rect x="105" y="16" width="5" height="3" fill={effectiveFill} stroke={stroke} strokeWidth="1.1" />
        </svg>
      );

    case 'archi.node':
      return (
        <svg viewBox="0 0 120 84" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <polygon points="3,16 18,3 117,3 117,68 102,81 3,81" fill={effectiveFill} {...common} />
          <polyline points="3,16 102,16 117,3" fill="none" {...common} />
          <line x1="102" y1="16" x2="102" y2="81" {...common} />
        </svg>
      );

    case 'archi.process':
      return (
        <svg viewBox="0 0 130 70" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="3" y="3" width="124" height="64" rx="12" fill={effectiveFill} {...common} />
          <polygon points="104,12 114,12 114,9 121,15 114,21 114,18 104,18" fill={headerFill} stroke={stroke} strokeWidth="1.2" />
        </svg>
      );

    case 'archi.service':
      return (
        <svg viewBox="0 0 130 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="3" y="3" width="124" height="54" rx="27" ry="27" fill={effectiveFill} {...common} />
        </svg>
      );

    case 'archi.data_object':
      return (
        <svg viewBox="0 0 120 74" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <rect x="3" y="3" width="114" height="68" rx="2" fill={effectiveFill} {...common} />
          <rect x="3" y="3" width="114" height="14" fill={headerFill} {...common} />
        </svg>
      );

    case 'sysml.flow_port':
      return (
        <svg viewBox="0 0 60 60" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="8" y="8" width="44" height="44" rx="3" fill={effectiveFill} {...common} />
          <line x1="14" y1="30" x2="40" y2="30" stroke={stroke} strokeWidth="2.4" />
          <polygon points="36,23 48,30 36,37" fill={stroke} />
        </svg>
      );

    case 'eip.channel':
      return (
        <svg viewBox="0 0 140 54" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          {gradientDef}
          <path d="M16 6 L124 6 C134 6, 134 48, 124 48 L16 48 C6 48, 6 6, 16 6 Z" fill={effectiveFill} {...common} />
          <ellipse cx="124" cy="27" rx="8" ry="21" fill={headerFill} {...common} />
        </svg>
      );

    case 'eip.router':
      return (
        <svg viewBox="0 0 90 76" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="4" y="4" width="82" height="68" rx="8" fill={effectiveFill} {...common} />
          <polygon points="45,14 68,38 45,62 22,38" fill={headerFill} stroke={stroke} strokeWidth="1.6" />
          <path d="M12 38 L34 38 M56 26 L76 26 M56 50 L76 50" stroke={stroke} strokeWidth="2" />
        </svg>
      );

    case 'eip.filter':
      return (
        <svg viewBox="0 0 90 76" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="4" y="4" width="82" height="68" rx="8" fill={effectiveFill} {...common} />
          <polygon points="20,16 70,16 50,40 50,60 40,60 40,40" fill={headerFill} stroke={stroke} strokeWidth="1.8" strokeLinejoin="round" />
        </svg>
      );

    case 'eip.splitter':
      return (
        <svg viewBox="0 0 90 76" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="4" y="4" width="82" height="68" rx="8" fill={effectiveFill} {...common} />
          <path d="M14 38 L40 38 M40 38 L72 20 M40 38 L74 38 M40 38 L72 56" fill="none" stroke={stroke} strokeWidth="2.4" strokeLinecap="round" />
        </svg>
      );

    case 'eip.aggregator':
      return (
        <svg viewBox="0 0 90 76" preserveAspectRatio={preserveAspectRatio} className={className} aria-hidden="true">
          <rect x="4" y="4" width="82" height="68" rx="8" fill={effectiveFill} {...common} />
          <path d="M16 20 L48 38 M14 38 L48 38 M16 56 L48 38 M48 38 L76 38" fill="none" stroke={stroke} strokeWidth="2.4" strokeLinecap="round" />
        </svg>
      );

    default:
      return null;
  }
}
