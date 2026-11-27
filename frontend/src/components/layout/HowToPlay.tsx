import { useGameStore } from '../../state/gameStore';

const STEPS = [
  { title: 'Place your bet', text: 'Choose a stake while the countdown runs. Betting closes when it ends.' },
  { title: 'Watch her climb', text: 'The witch takes off at 1.00x and the multiplier rises the longer she stays up.' },
  { title: 'Cash out in time', text: 'Cash out before she crashes to win your stake times the multiplier.' },
  { title: 'Or set auto cash-out', text: 'Pick a target and the game cashes you out when it is reached, if she is still flying.' },
];

export function HowToPlay() {
  const realWallet = useGameStore((state) => Boolean(state.player?.currency) && !state.player?.demo);
  return (
    <div className="how-to">
      <h2 className="panel__title">How to Play</h2>
      <ol className="how-to__steps">
        {STEPS.map((step, index) => (
          <li key={step.title} className="how-to__step">
            <span className="how-to__number">{index + 1}</span>
            <div>
              <h3>{step.title}</h3>
              <p>{step.text}</p>
            </div>
          </li>
        ))}
      </ol>
      <p className="how-to__note">
        If she crashes before your cash-out is accepted, the bet is lost.{' '}
        {realWallet
          ? 'Bets and winnings use your casino wallet balance.'
          : 'This is a demo: credits are virtual and have no value.'}
      </p>
    </div>
  );
}
