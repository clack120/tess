import UAParser from 'ua-parser-js';

// Entry uses UAParser for the device block, and also checks the legacy IE touch property.
export function entryDeviceEnvironment(userAgent: string, windowLike: object,
  navigatorLike: { maxTouchPoints?: number; msMaxTouchPoints?: number }): { deviceType: "desktop" | "mobile" | "tablet"; touch: boolean } {
  const type = new UAParser(userAgent).getDevice().type;
  const deviceType = type === 'mobile' || type === 'tablet' ? type : 'desktop';
  const touch = 'ontouchstart' in windowLike || (navigatorLike.maxTouchPoints ?? 0) > 0
    || (navigatorLike.msMaxTouchPoints ?? 0) > 0;
  return { deviceType, touch };
}
