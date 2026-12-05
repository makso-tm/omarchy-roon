import QtQuick
import qs.Ui
import qs.Commons
import "Model.js" as Model

// One output's volume: mute, a slider (or steps for outputs that only take
// up/down), and the value. In a grouped zone it also names the output and
// can take it out of the group.
Item {
  id: row

  property var output: null
  property var owner: null
  property bool showName: false

  readonly property var volume: output ? output.volume : null
  readonly property bool incremental: !!volume && volume.type === "incremental"
  readonly property color fg: owner ? owner.fg : Commons.Color.foreground

  implicitHeight: Math.max(slider.implicitHeight, muteButton.implicitHeight)

  property real pending: 0
  Timer {
    id: throttle
    interval: 150
    onTriggered: row.send(row.pending)
  }
  function send(value) {
    if (owner && output) owner.command({ op: "volume", output: output.id, how: "absolute", value: Model.snapVolume(value, volume) })
  }

  Row {
    anchors.fill: parent
    spacing: Style.space(6)

    Text {
      id: nameLabel
      textFormat: Text.PlainText
      visible: row.showName
      width: visible ? Style.space(84) : 0
      anchors.verticalCenter: parent.verticalCenter
      text: row.output ? row.output.name : ""
      elide: Text.ElideRight
      color: row.fg
      font.family: Style.font.family
      font.pixelSize: Style.font.bodySmall
    }

    Button {
      id: muteButton
      anchors.verticalCenter: parent.verticalCenter
      iconText: row.volume && row.volume.muted ? "\u{F0581}" : "\u{F057E}"
      tooltipText: row.owner ? (row.volume && row.volume.muted ? row.owner.t("volume.unmute") : row.owner.t("volume.mute")) : ""
      foreground: row.fg
      selected: !!row.volume && row.volume.muted
      onClicked: row.owner.command({ op: "mute", output: row.output.id, mute: !row.volume.muted })
    }

    PanelSlider {
      id: slider
      visible: !row.incremental
      bar: row.owner ? row.owner.bar : null
      anchors.verticalCenter: parent.verticalCenter
      width: visible ? parent.width - nameLabel.width - muteButton.width - valueLabel.width - ungroup.width - parent.spacing * (row.showName ? 4 : 3) : 0
      minimum: row.volume && typeof row.volume.min === "number" ? row.volume.min : 0
      maximum: row.volume && typeof row.volume.max === "number" ? row.volume.max : 100
      step: row.volume ? row.volume.step : 1
      value: row.volume && typeof row.volume.value === "number" ? row.volume.value : 0
      opacity: row.volume && row.volume.muted ? 0.5 : 1
      onMoved: function(v) { row.pending = v; if (!throttle.running) throttle.start() }
      onReleased: function(v) { throttle.stop(); row.send(v) }
    }

    Row {
      visible: row.incremental
      anchors.verticalCenter: parent.verticalCenter
      spacing: Style.space(4)
      Button {
        iconText: "\u{F0374}"
        tooltipText: row.owner ? row.owner.t("volume.down") : ""
        foreground: row.fg
        onClicked: row.owner.command({ op: "volume", output: row.output.id, how: "relative_step", value: -1 })
      }
      Button {
        iconText: "\u{F0415}"
        tooltipText: row.owner ? row.owner.t("volume.up") : ""
        foreground: row.fg
        onClicked: row.owner.command({ op: "volume", output: row.output.id, how: "relative_step", value: 1 })
      }
    }

    Text {
      id: valueLabel
      textFormat: Text.PlainText
      anchors.verticalCenter: parent.verticalCenter
      width: Style.space(row.volume && row.volume.type === "db" ? 52 : 28)
      horizontalAlignment: Text.AlignRight
      text: Model.formatVolume(row.volume ? Object.assign({}, row.volume, { value: slider.dragging ? slider.liveValue : row.volume.value }) : null)
      color: Qt.darker(row.fg, 1.4)
      font.family: Style.font.family
      font.pixelSize: Style.font.caption
      font.features: { "tnum": 1 }
    }

    Button {
      id: ungroup
      visible: row.showName
      width: visible ? implicitWidth : 0
      anchors.verticalCenter: parent.verticalCenter
      iconText: "\u{F033A}"
      tooltipText: row.owner ? row.owner.t("volume.ungroup") : ""
      foreground: row.fg
      onClicked: row.owner.command({ op: "ungroup", outputs: [row.output.id] })
    }
  }
}
