import QtQuick
import qs.Ui
import qs.Commons
import qs.Commons as Commons
import "Model.js" as Model

// Where the bridge finds the Roon Core: searching the network (the default)
// or a fixed address, for a Core on another subnet or behind a VPN.
Column {
  id: settings

  property var owner: null
  property var strings: null

  // Shows the address field before anything is saved.
  property bool editing: false
  readonly property bool manual: editing || (owner && owner.mode === "manual")
  property string error: ""

  spacing: Style.space(6)

  function t(key) { return strings ? strings.t(key) : key }

  function apply() {
    var address = Model.parseAddress(field.text, 9330)
    if (!address) { settings.error = t("conn.invalid"); return }
    settings.error = ""
    // Keep the field open with what was typed until the bridge has saved it:
    // after a failure (shown by the widget) the user can simply try again (#28).
    owner.configure(address.host, address.port, function(ok) {
      if (ok) settings.editing = false
    })
  }

  component Label: Text {
    textFormat: Text.PlainText
    color: settings.owner ? settings.owner.fg : Commons.Color.foreground
    font.family: settings.owner ? settings.owner.fontFamily : Style.font.family
    font.pixelSize: Style.font.bodySmall
    wrapMode: Text.Wrap
    width: settings.width
  }

  Label {
    font.pixelSize: Style.font.subtitle
    font.bold: true
    text: !owner ? "" : owner.paired ? settings.t("conn.title")
      : owner.connected ? settings.t("status.authorize")
      : settings.t("conn.title")
  }

  Label {
    color: owner ? owner.fgDim : Commons.Color.foreground
    text: {
      if (!owner) return ""
      if (owner.paired) return settings.t("conn.connected").arg(owner.coreName).arg(owner.coreHost)
      if (owner.connected) return settings.t("status.authorizeHint")
      if (owner.mode === "manual") return settings.t("conn.connecting").arg(Model.formatAddress(owner.configuredHost, owner.configuredPort))
      return settings.t("conn.searching")
    }
  }

  Row {
    spacing: Style.space(6)

    Button {
      text: settings.t("conn.auto")
      iconText: "\u{F0349}"
      fontSize: Style.font.bodySmall
      iconSize: Style.font.body
      foreground: settings.owner ? settings.owner.fg : Commons.Color.foreground
      bordered: true
      selected: !settings.manual
      onClicked: {
        settings.editing = false
        settings.error = ""
        if (settings.owner.mode !== "auto") settings.owner.configure("", 9330)
      }
    }
    Button {
      text: settings.t("conn.manual")
      iconText: "\u{F0A60}"
      fontSize: Style.font.bodySmall
      iconSize: Style.font.body
      foreground: settings.owner ? settings.owner.fg : Commons.Color.foreground
      bordered: true
      selected: settings.manual
      onClicked: {
        settings.editing = true
        field.text = Model.formatAddress(settings.owner.configuredHost, settings.owner.configuredPort)
        field.forceActiveFocus()
      }
    }
  }

  Row {
    visible: settings.manual
    spacing: Style.space(6)
    width: settings.width

    TextField {
      id: field
      width: parent.width - connectButton.width - parent.spacing
      foreground: settings.owner ? settings.owner.fg : Commons.Color.foreground
      font.pixelSize: Style.font.bodySmall
      placeholderText: settings.t("conn.placeholder")
      inputMethodHints: Qt.ImhNoAutoUppercase | Qt.ImhNoPredictiveText | Qt.ImhUrlCharactersOnly
      maximumLength: 260
      text: settings.owner ? Model.formatAddress(settings.owner.configuredHost, settings.owner.configuredPort) : ""
      onAccepted: settings.apply()
    }
    Button {
      id: connectButton
      anchors.verticalCenter: parent.verticalCenter
      text: settings.t("conn.apply")
      fontSize: Style.font.bodySmall
      foreground: settings.owner ? settings.owner.fg : Commons.Color.foreground
      bordered: true
      onClicked: settings.apply()
    }
  }

  Label {
    visible: settings.error !== ""
    color: Commons.Color.urgent
    font.pixelSize: Style.font.caption
    text: settings.error
  }

  Label {
    visible: !!owner && owner.mode === "auto" && !owner.connected && !settings.editing
    color: owner ? owner.fgDim : Commons.Color.foreground
    font.pixelSize: Style.font.caption
    text: settings.t("conn.searchHint")
  }
}
