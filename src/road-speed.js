// Usual driving speed by road class, in metres per second; signal timing along a street follows it.
const SPEEDS = { trunk: 70, trunk_link: 50, primary: 45, secondary: 40, tertiary: 35 };
export const roadSpeed = road => (SPEEDS[road.k] || 30) / 3.6;
