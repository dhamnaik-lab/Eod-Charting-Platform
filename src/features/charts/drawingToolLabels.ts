import type { DrawingTool } from '@/engine/types';

/** Display labels for drawing tools (shared by the chart canvas and the status-bar tool chip). */
export function getDrawingToolLabel(tool: DrawingTool): string {
  switch (tool) {
    case 'cursor':
      return 'Cursor';
    case 'crosshair':
      return 'Crosshair';
    case 'hline':
      return 'Horizontal Line';
    case 'vline':
      return 'Vertical Line';
    case 'trendline':
      return 'Trend Line';
    case 'extendedLine':
      return 'Extended Line';
    case 'horizontalRay':
      return 'Horizontal Ray';
    case 'crossLine':
      return 'Cross Line';
    case 'infoLine':
      return 'Info Line';
    case 'trendAngle':
      return 'Trend Angle';
    case 'priceRange':
      return 'Price Range';
    case 'dateRange':
      return 'Date Range';
    case 'regressionTrend':
      return 'Regression Trend';
    case 'fibTimeZone':
      return 'Fib Time Zone';
    case 'fibCircles':
      return 'Fib Circles';
    case 'fibArcs':
      return 'Fib Speed Resistance Arcs';
    case 'gannBox':
      return 'Gann Box';
    case 'circle':
      return 'Circle';
    case 'ellipse':
      return 'Ellipse';
    case 'forecast':
      return 'Forecast';
    case 'arrowMarker':
      return 'Arrow Marker';
    case 'arrowUp':
      return 'Arrow Up';
    case 'arrowDown':
      return 'Arrow Down';
    case 'flatChannel':
      return 'Flat Top / Bottom';
    case 'disjointChannel':
      return 'Disjoint Channel';
    case 'triangle':
      return 'Triangle';
    case 'rotatedRect':
      return 'Rotated Rectangle';
    case 'arc':
      return 'Arc';
    case 'andrewsPitchfork':
      return "Andrews' Pitchfork";
    case 'schiffPitchfork':
      return 'Schiff Pitchfork';
    case 'modifiedSchiffPitchfork':
      return 'Modified Schiff Pitchfork';
    case 'insidePitchfork':
      return 'Inside Pitchfork';
    case 'trendFibExtension':
      return 'Trend-Based Fib Extension';
    case 'fibChannel':
      return 'Fibonacci Channel';
    case 'fibTimeExtension':
      return 'Trend-Based Fib Time';
    case 'fibWedge':
      return 'Fib Wedge';
    case 'pitchfan':
      return 'Pitchfan';
    case 'longPosition':
      return 'Long Position';
    case 'shortPosition':
      return 'Short Position';
    case 'projection':
      return 'Projection';
    case 'xabcdPattern':
      return 'XABCD Pattern';
    case 'abcdPattern':
      return 'ABCD Pattern';
    case 'headAndShouldersPattern':
      return 'Head and Shoulders';
    case 'doubleTopBottomPattern':
      return 'Double Top / Bottom';
    case 'tripleTopBottomPattern':
      return 'Triple Top / Bottom';
    case 'elliottImpulse':
      return 'Elliott Impulse';
    case 'elliottCorrection':
      return 'Elliott Correction';
    case 'ray':
      return 'Ray';
    case 'arrow':
      return 'Arrow';
    case 'rect':
      return 'Rectangle';
    case 'text':
      return 'Text';
    case 'channel':
      return 'Parallel Channel';
    case 'fib':
      return 'Fib Retracement';
    case 'fibExtension':
      return 'Fib Projection (Legacy)';
    case 'fibFan':
      return 'Fib Fan';
    case 'gann':
      return 'Gann Fan';
    default:
      return 'Tool';
  }
}
