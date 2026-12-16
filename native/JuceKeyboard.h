#pragma once

#include <juce_gui_basics/juce_gui_basics.h>

#include <vector>

namespace artemis::osk {

// Native counterpart of the React keyboard. The host owns this component as
// a sibling of its content root, so the keys can sit above transformed JUCE
// views without taking focus from the active TextEditor.
class JuceKeyboard : public juce::Component, private juce::FocusChangeListener {
public:
  JuceKeyboard(juce::Component& host, juce::Component& contentRoot);
  ~JuceKeyboard() override;

  void layoutIn(juce::Rectangle<int> hostBounds);
  void hide();
  void paint(juce::Graphics& g) override;
  void resized() override;

private:
  enum class Layer { alpha, number, symbol, numpad };
  enum class Action { text, hide, backspace, shift, enter, layer, left, right, up, down };
  struct KeySpec {
    juce::String label;
    juce::String text;
    int span = 2;
    Action action = Action::text;
    Layer nextLayer = Layer::alpha;
    bool active = false;
  };
  class KeyButton;

  void globalFocusChanged(juce::Component* focused) override;
  void mouseDown(const juce::MouseEvent& event) override;
  void showFor(juce::TextEditor& editor);
  void press(const KeySpec& key);
  void rebuild();
  void requestRebuild();
  void restoreTargetFocusSoon();
  std::vector<std::vector<KeySpec>> makeRows() const;
  juce::TextEditor* target() const { return target_.getComponent(); }

  juce::Component& host_;
  juce::Component& contentRoot_;
  juce::Component::SafePointer<juce::TextEditor> target_;
  juce::OwnedArray<KeyButton> keys_;
  std::vector<int> rowLengths_;
  std::vector<int> rowSpans_;
  Layer layer_ = Layer::alpha;
  bool shift_ = false;
  bool capsLock_ = false;
  bool rebuildPending_ = false;
  juce::int64 lastShiftMs_ = 0;
  juce::int64 keyPressUntilMs_ = 0;
};

}  // namespace artemis::osk
