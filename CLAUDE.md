# Instruções para o Claude

## Reiniciar containers

Sempre que o usuário pedir para reiniciar os containers, e também sempre que terminar a execução de um pedido do usuário (depois de editar, testar e fazer o commit), rode:

```
./deploy/request restart backend
./deploy/request restart frontend
```
