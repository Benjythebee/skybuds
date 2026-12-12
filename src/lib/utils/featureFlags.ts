const searchParams = new URLSearchParams(window.location.search);

export const isViewMode = searchParams.get('view') === 'true';
export const isDebugMode = searchParams.get('debug') === 'true';

/** `?focus=<tokenId>`: fly to that Skybud once it is on the island and follow it */
const focusParam = parseInt(searchParams.get('focus') || '', 10);
export const focusTokenId: number | null =
  Number.isInteger(focusParam) && focusParam > 0 ? focusParam : null;

/** `?weather=clear|rain|snow|fog`: pin the weather (embeds, testing) */
const weatherParam = searchParams.get('weather');
export const weatherOverride =
  weatherParam === 'clear' ||
  weatherParam === 'rain' ||
  weatherParam === 'snow' ||
  weatherParam === 'fog'
    ? weatherParam
    : null;
