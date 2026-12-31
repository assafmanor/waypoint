import { appUrl } from '../oauth/oauth-metadata';

/** The Travelive page that asks the person. It opens only for the one who was asked. */
export const approvalLink = (id: string): string => appUrl(`/assistant/approve/${id}`);
