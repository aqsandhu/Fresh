// A correct PIN was sometimes refused: with one field per digit, digits typed
// quickly were dropped or landed in the wrong box, and the dots hid it.
import React, { useState } from 'react';
import { TextInput, Text } from 'react-native';
import { render, fireEvent, act } from '@testing-library/react-native';
import PinInput from '@components/auth/PinInput';
import OtpInput from '@components/auth/OtpInput';

const Harness = ({ onComplete, clear }: { onComplete: (p: string) => void; clear?: boolean }) => {
  const [v, setV] = useState('');
  return (
    <>
      <PinInput value={v} onChange={setV} onComplete={(p) => { onComplete(p); if (clear) setV(''); }} />
      <Text>{`value:${v}`}</Text>
    </>
  );
};

describe('PinInput', () => {
  it('is one field: digits typed in one burst arrive complete and in order', () => {
    const done = jest.fn();
    const s = render(<Harness onComplete={done} />);
    const fields = s.UNSAFE_getAllByType(TextInput);
    expect(fields).toHaveLength(1);
    fireEvent.changeText(fields[0], '4');
    fireEvent.changeText(fields[0], '482'); // two keys before the screen redrew
    fireEvent.changeText(fields[0], '4826');
    expect(done).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith('4826');
  });

  it('correcting a digit works, and only digits count', () => {
    const done = jest.fn();
    const s = render(<Harness onComplete={done} />);
    const field = s.UNSAFE_getByType(TextInput);
    fireEvent.changeText(field, '483');
    fireEvent.changeText(field, '48');
    fireEvent.changeText(field, '48-2');
    fireEvent.changeText(field, '4826');
    expect(done).toHaveBeenCalledWith('4826');
  });

  it('the same event twice does not send the PIN twice', () => {
    const done = jest.fn();
    const s = render(<Harness onComplete={done} />);
    const field = s.UNSAFE_getByType(TextInput);
    fireEvent.changeText(field, '4826');
    fireEvent.changeText(field, '4826');
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('after a refused PIN the next one is typed from the first box again', () => {
    const done = jest.fn();
    const s = render(<Harness onComplete={done} clear />);
    const field = s.UNSAFE_getByType(TextInput);
    fireEvent.changeText(field, '1111');
    expect(s.getByText('value:')).toBeTruthy();
    fireEvent.changeText(field, '4826');
    expect(done.mock.calls).toEqual([['1111'], ['4826']]);
  });

  it('an SMS code is never offered for the PIN, only for the code', async () => {
    const pin = render(<PinInput value="" onChange={() => undefined} />).UNSAFE_getByType(TextInput);
    expect(pin.props.autoComplete).toBe('off');
    expect(pin.props.textContentType).toBe('none');
    expect(pin.props.secureTextEntry).toBe(true);
    const otp = render(<OtpInput value="" onChange={() => undefined} />).UNSAFE_getByType(TextInput);
    expect(otp.props.autoComplete).toBe('sms-otp');
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
  });
});
