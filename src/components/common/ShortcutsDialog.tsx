import { shortcuts, type ShortcutGroup } from "../../lib/shortcuts";
import { Modal } from "./Modal";
import { tr } from "../../lib/i18n";

/** 단축키 목록 (Ctrl+Shift+/, 터미널 밖에서는 F1). */
export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal title={tr("단축키")} onClose={onClose} wide>
      <div className="shortcuts">
        {/* 탭·분할 창은 왼쪽, 나머지는 오른쪽 */}
        <div className="shortcuts-column">{shortcuts().slice(0, 2).map(renderGroup)}</div>
        <div className="shortcuts-column">{shortcuts().slice(2).map(renderGroup)}</div>
      </div>
    </Modal>
  );
}

function renderGroup(group: ShortcutGroup) {
  return (
    <section key={group.title}>
      <h3>{group.title}</h3>
      <table>
        <tbody>
          {group.items.map((item) => (
            <tr key={item.label + item.keys.join()}>
              <td className="shortcut-keys">
                {item.keys.map((k, i) => (
                  <span key={k}>
                    {i > 0 && <span className="shortcut-or"> / </span>}
                    <kbd>{k}</kbd>
                  </span>
                ))}
              </td>
              <td>
                {item.label}
                {item.note && <div className="hint">{item.note}</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
