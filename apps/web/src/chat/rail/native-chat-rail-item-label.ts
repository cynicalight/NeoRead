// Adapted from Orca (MIT), see public/orca-rail-LICENSE.txt.
import { t } from "../../i18n";
import type { NativeChatRailItem } from "./native-chat-message-rail-items";
export function nativeChatRailItemLabel(item: NativeChatRailItem) {
  return item.text || (item.hasImages ? t("图片附件") : t("消息"));
}
