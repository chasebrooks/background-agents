import { oauthClientHost } from "@open-inspect/shared/types/personal-access-tokens";
import { Badge } from "@/components/ui/badge";

/**
 * Marks a token an app received by signing in with OAuth. It names the app by the host serving its
 * client ID metadata document, as consent did, not by the name the document gives itself, which
 * only the token's name repeats. The document's full URL is the badge's title.
 */
export function OAuthClientBadge({ clientId }: { clientId: string }) {
  return (
    <Badge variant="info" className="gap-1" title={clientId}>
      Signed in from <span className="font-mono">{oauthClientHost(clientId)}</span>
    </Badge>
  );
}
