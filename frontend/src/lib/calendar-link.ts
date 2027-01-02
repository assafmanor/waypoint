// Where a calendar app finds the trip (ADR-0248).
import { API_BASE_URL } from '../constants';

/** The whole address, host as served. Unlike `publicAppUrl` it keeps `www.`: a calendar service
 *  reads this, and not every one follows the redirect a browser would. */
export const calendarUrl = (path: string): string =>
  new URL(path, new URL(API_BASE_URL || '/', window.location.origin)).toString();

/** As shown on the row. */
export const calendarUrlLabel = (path: string): string =>
  calendarUrl(path).replace(/^https?:\/\//i, '');

/** The same address as an instruction to subscribe, which an iPhone answers with one tap. */
export const calendarSubscribeUrl = (path: string): string =>
  calendarUrl(path).replace(/^https?:/i, 'webcal:');
